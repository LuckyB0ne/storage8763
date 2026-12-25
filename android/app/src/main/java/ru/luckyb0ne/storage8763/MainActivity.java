package ru.luckyb0ne.storage8763;

import android.annotation.TargetApi;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.ProgressDialog;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Локальный WebView, общие сохранения и обновление только внутреннего HTML. */
public final class MainActivity extends Activity {
    private static final String TAG = "Storage8763";
    private static final long AUTO_CHECK_THROTTLE_MS = 30000;
    private static final long PERIODIC_CHECK_HOURS = 6;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();
    private final AtomicBoolean checkRunning = new AtomicBoolean(false);
    private final AtomicBoolean downloadRunning = new AtomicBoolean(false);

    private WebView webView;
    private SharedPreferences updatePrefs;
    private SharedPreferences gamePrefs;
    private GameUpdater updater;
    private File contentDir;
    private volatile ContentRef loadedRef;
    private volatile boolean resumed;
    private volatile boolean destroyed;
    private volatile long lastAutoCheck;
    private int offeredCode;
    private ProgressDialog progressDialog;
    private AlertDialog activeDialog;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;

    private static final class ContentRef {
        final int code;
        final String version;
        final String file;
        final String sha256;

        ContentRef(int code, String version, String file, String sha256) {
            this.code = code;
            this.version = value(version);
            this.file = value(file);
            this.sha256 = value(sha256);
        }

        private static String value(String value) { return value == null ? "" : value; }
    }

    private enum CheckStatus { CURRENT, UPDATE, INCOMPATIBLE, OFFLINE, ERROR }

    private static final class CheckResult {
        final CheckStatus status;
        final GameUpdater.Manifest manifest;
        final String message;

        CheckResult(CheckStatus status, GameUpdater.Manifest manifest, String message) {
            this.status = status;
            this.manifest = manifest;
            this.message = value(message);
        }

        private static String value(String value) { return value == null ? "" : value; }
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN
                | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        updatePrefs = getSharedPreferences("update_state", MODE_PRIVATE);
        gamePrefs = getSharedPreferences("game_data", MODE_PRIVATE);
        contentDir = new File(getFilesDir(), "content");
        if (!contentDir.isDirectory()) contentDir.mkdirs();
        updater = new GameUpdater(new GameUpdater.HttpTransport());
        WebView.setWebContentsDebuggingEnabled(false);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(26, 16, 11));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        setContentView(webView);
        configureWebView();
        loadGame();
        applyImmersiveMode();

        // При каждом запуске — отдельная проверка. Далее тот же цикл повторяется каждые 6 часов.
        mainHandler.postDelayed(() -> checkForUpdates(false, true), 1800);
        scheduler.scheduleWithFixedDelay(() -> {
            if (resumed && !destroyed) checkForUpdates(false, false);
        }, PERIODIC_CHECK_HOURS, PERIODIC_CHECK_HOURS, TimeUnit.HOURS);
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setTextZoom(100);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        webView.addJavascriptInterface(new GameBridge(), "StorageAndroid");
        webView.setWebViewClient(createWebViewClient());
    }

    private WebViewClient createWebViewClient() {
        // Keep the API-24 type out of the legacy client's class hierarchy.
        // This avoids verifier/NoClassDefFoundError failures on Android 6.
        if (Build.VERSION.SDK_INT >= 24) return new Api24GameWebViewClient();
        return new GameWebViewClient();
    }

    private class GameWebViewClient extends WebViewClient {
        @Override
        @SuppressWarnings("deprecation")
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return !isAllowedGameUri(url == null ? null : Uri.parse(url));
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            mainHandler.post(MainActivity.this::notifyContentState);
        }
    }

    @TargetApi(24)
    private final class Api24GameWebViewClient extends GameWebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            // Внешняя навигация запрещена. GameUpdater и явно выбранный игроком
            // WebSocket relay не открывают сайты внутри этого WebView.
            return !isAllowedGameUri(request.getUrl());
        }
    }

    private boolean isAllowedGameUri(Uri uri) {
        if (uri == null) return false;
        String value = uri.toString();
        if ("file:///android_asset/game.html".equals(value)) return true;
        ContentRef ref = loadedRef;
        return ref != null && !ref.file.isEmpty()
                && value.equals(Uri.fromFile(new File(contentDir, ref.file)).toString());
    }

    private void loadGame() {
        ContentRef ref = resolveLoadableRef();
        loadedRef = ref;
        String url = ref.file.isEmpty() ? "file:///android_asset/game.html"
                : Uri.fromFile(new File(contentDir, ref.file)).toString();
        webView.clearCache(true);
        webView.loadUrl(url);
        notifyContentState();
    }

    private ContentRef bundledRef() {
        return new ContentRef(GameConfig.BUNDLED_CONTENT_CODE, GameConfig.BUNDLED_VERSION, "", "");
    }

    private ContentRef readRef(String prefix, boolean current) {
        int defaultCode = current ? GameConfig.BUNDLED_CONTENT_CODE : 0;
        String defaultVersion = current ? GameConfig.BUNDLED_VERSION : "";
        int code = updatePrefs.getInt(prefix + "code", defaultCode);
        String version = updatePrefs.getString(prefix + "version", defaultVersion);
        String file = updatePrefs.getString(prefix + "file", "");
        String sha = updatePrefs.getString(prefix + "sha", "");
        if (current && code == GameConfig.BUNDLED_CONTENT_CODE && value(file).isEmpty()) return bundledRef();
        return new ContentRef(code, version, file, sha);
    }

    private ContentRef currentRef() { return readRef("current_", true); }
    private ContentRef previousRef() { return readRef("previous_", false); }

    private boolean isUsable(ContentRef ref) {
        if (ref == null || ref.code <= 0) return false;
        if (ref.file.isEmpty()) return ref.code == GameConfig.BUNDLED_CONTENT_CODE;
        return GameUpdater.isUsableFile(contentDir, ref.file, ref.sha256);
    }

    private ContentRef resolveLoadableRef() {
        ContentRef current = currentRef();
        if (isUsable(current)) return current;
        Log.w(TAG, "Текущий HTML повреждён; пробуем предыдущую копию");
        ContentRef previous = previousRef();
        if (isUsable(previous)) {
            try {
                writeRefs(previous, new ContentRef(0, "", "", ""));
                return previous;
            } catch (IOException e) {
                Log.e(TAG, "Не удалось восстановить предыдущую копию", e);
            }
        }
        ContentRef bundled = bundledRef();
        try {
            writeRefs(bundled, new ContentRef(0, "", "", ""));
        } catch (IOException e) {
            Log.e(TAG, "Не удалось сбросить состояние обновления", e);
        }
        return bundled;
    }

    private static void putRef(SharedPreferences.Editor editor, String prefix, ContentRef ref) {
        editor.putInt(prefix + "code", ref.code)
                .putString(prefix + "version", ref.version)
                .putString(prefix + "file", ref.file)
                .putString(prefix + "sha", ref.sha256);
    }

    private void writeRefs(ContentRef current, ContentRef previous) throws IOException {
        SharedPreferences.Editor editor = updatePrefs.edit();
        putRef(editor, "current_", current);
        putRef(editor, "previous_", previous);
        if (!editor.commit()) throw new IOException("Не удалось сохранить состояние версии");
    }

    private void activateInstallation(GameUpdater.Installation installation) throws IOException {
        ContentRef old = currentRef();
        ContentRef next = new ContentRef(installation.contentCode, installation.version,
                installation.file.getName(), installation.sha256);
        writeRefs(next, old);
        clearAvailable();
        cleanupContentFiles();
    }

    private void cleanupContentFiles() {
        ContentRef current = currentRef(), previous = previousRef();
        File[] files = contentDir.listFiles();
        if (files == null) return;
        for (File file : files) {
            String name = file.getName();
            if (!name.startsWith("game-") || !name.endsWith(".html")) continue;
            if (name.equals(current.file) || name.equals(previous.file)) continue;
            if (!file.delete()) Log.w(TAG, "Не удалён старый файл " + name);
        }
    }

    private void clearAvailable() {
        updatePrefs.edit().remove("available_code").remove("available_version").apply();
    }

    private boolean canRollback() {
        ContentRef previous = previousRef();
        return previous.code > 0 && isUsable(previous);
    }

    private String contentInfo() {
        try {
            ContentRef shown = loadedRef != null ? loadedRef : currentRef();
            ContentRef installed = currentRef();
            ContentRef previous = previousRef();
            boolean rollback = canRollback();
            int availableCode = updatePrefs.getInt("available_code", 0);
            String available = availableCode > installed.code
                    ? value(updatePrefs.getString("available_version", "")) : "";
            JSONObject json = new JSONObject();
            json.put("version", shown.version);
            json.put("code", shown.code);
            json.put("installedVersion", installed.version);
            json.put("shellCode", GameConfig.SHELL_CODE);
            json.put("canRollback", rollback);
            json.put("previousVersion", rollback ? previous.version : "");
            json.put("availableVersion", available);
            return json.toString();
        } catch (Exception e) {
            Log.e(TAG, "Не удалось собрать contentInfo", e);
            return "{}";
        }
    }

    private void notifyContentState() {
        if (destroyed || webView == null) return;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(this::notifyContentState);
            return;
        }
        String json = contentInfo();
        String script = "try{if(window.StorageUpdates&&window.StorageUpdates.refresh)"
                + "window.StorageUpdates.refresh(JSON.parse(" + JSONObject.quote(json) + "));}catch(e){}";
        webView.evaluateJavascript(script, null);
    }

    private void checkForUpdates(boolean manual) { checkForUpdates(manual, false); }

    private void checkForUpdates(final boolean manual, final boolean launch) {
        long now = SystemClock.elapsedRealtime();
        if (!manual && !launch && now - lastAutoCheck < AUTO_CHECK_THROTTLE_MS) return;
        if (!manual) lastAutoCheck = now;
        if (!checkRunning.compareAndSet(false, true)) {
            if (manual) runOnUiThread(() -> showMessage("Обновление", "Проверка уже выполняется."));
            return;
        }
        if (manual) runOnUiThread(() -> showProgress("Проверяем GitHub…"));
        networkExecutor.execute(() -> {
            CheckResult result;
            try {
                if (!isOnline()) {
                    result = new CheckResult(CheckStatus.OFFLINE, null, "Нет подключения к интернету.");
                } else {
                    GameUpdater.Manifest manifest = updater.fetchManifest(GameConfig.UPDATE_MANIFEST_URL);
                    ContentRef current = currentRef();
                    if (manifest.minShellCode > GameConfig.SHELL_CODE) {
                        result = new CheckResult(CheckStatus.INCOMPATIBLE, manifest,
                                "Версия " + manifest.version + " требует более новой Android-оболочки.");
                    } else if (manifest.contentCode <= current.code) {
                        clearAvailable();
                        result = new CheckResult(CheckStatus.CURRENT, manifest, "");
                    } else {
                        updatePrefs.edit().putInt("available_code", manifest.contentCode)
                                .putString("available_version", manifest.version).apply();
                        result = new CheckResult(CheckStatus.UPDATE, manifest, "");
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "Ошибка проверки обновления", e);
                result = new CheckResult(CheckStatus.ERROR, null, cleanError(e));
            } finally {
                checkRunning.set(false);
            }
            final CheckResult finished = result;
            runOnUiThread(() -> {
                if (destroyed) return;
                dismissProgress();
                handleCheckResult(finished, manual);
            });
        });
    }

    private void handleCheckResult(CheckResult result, boolean manual) {
        notifyContentState();
        if (result.status == CheckStatus.CURRENT) {
            if (manual) showCurrentDialog();
            return;
        }
        if (result.status == CheckStatus.UPDATE) {
            if (manual) showUpdateOffer(result.manifest);
            else offerAutomaticUpdate(result.manifest);
            return;
        }
        if (!manual) return; // Автопроверка не мешает офлайн-игре сообщениями об ошибке.
        if (result.status == CheckStatus.OFFLINE) {
            showMessage("Обновление", "Интернет недоступен. Игра по-прежнему полностью работает офлайн.\nПодключитесь к сети и повторите проверку.");
        } else if (result.status == CheckStatus.INCOMPATIBLE) {
            showMessage("Обновление", result.message + "\nТекущая игра остаётся рабочей.");
        } else {
            showMessage("Не удалось проверить", result.message + "\nТекущая игра не изменена и работает офлайн.");
        }
    }

    private void offerAutomaticUpdate(final GameUpdater.Manifest manifest) {
        if (!resumed || offeredCode == manifest.contentCode) return;
        webView.evaluateJavascript("try{(window.__svalka&&window.__svalka.screen==='menu')?'menu':'busy'}catch(e){'busy'}", value -> {
            if (!resumed || !"\"menu\"".equals(value)) return;
            if (offeredCode == manifest.contentCode) return;
            showUpdateOffer(manifest);
        });
    }

    private void showCurrentDialog() {
        ContentRef current = currentRef();
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("Обновление игры")
                .setMessage("Установлена версия " + current.version + ".\nБолее новой версии на GitHub нет.\nИгра полностью работает без интернета.")
                .setPositiveButton("ЗАКРЫТЬ", null);
        if (canRollback()) {
            ContentRef previous = previousRef();
            builder.setNeutralButton("ВЕРСИЯ " + previous.version,
                    (dialog, which) -> confirmSwitchToPrevious(previous));
        }
        showDialog(builder);
    }

    private void showUpdateOffer(GameUpdater.Manifest manifest) {
        // Offer once per app run; a new launch may offer it again if the user
        // chose "later". The manual button remains available in all cases.
        offeredCode = manifest.contentCode;
        String notes = manifest.notes.isEmpty() ? "" : "\n\n" + manifest.notes;
        String message = "Доступна версия " + manifest.version + ".\nУстановлена: " + currentRef().version
                + notes + "\n\nБудет обновлён только внутренний HTML. APK заменять не нужно.\nНастройки и полигоны сохранятся.";
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("Найдено обновление")
                .setMessage(message)
                .setPositiveButton("УСТАНОВИТЬ", (dialog, which) -> downloadUpdate(manifest))
                .setNegativeButton("ПОЗЖЕ", null);
        if (canRollback()) {
            ContentRef previous = previousRef();
            builder.setNeutralButton("ВЕРСИЯ " + previous.version,
                    (dialog, which) -> confirmSwitchToPrevious(previous));
        }
        showDialog(builder);
    }

    private void downloadUpdate(final GameUpdater.Manifest manifest) {
        if (!downloadRunning.compareAndSet(false, true)) return;
        showProgress("Загружаем версию " + manifest.version + "…\nЗатем проверим SHA-256.");
        networkExecutor.execute(() -> {
            GameUpdater.Installation installation = null;
            String error = "";
            try {
                if (!isOnline()) throw new IOException("Интернет пропал. Повторите обновление при подключении.");
                installation = updater.download(manifest, contentDir);
                activateInstallation(installation);
            } catch (Exception e) {
                // Downloading a file is not the same as activating it. Never
                // show a success dialog if the preference commit failed.
                installation = null;
                Log.w(TAG, "Ошибка загрузки обновления", e);
                error = cleanError(e);
            } finally {
                downloadRunning.set(false);
            }
            final GameUpdater.Installation installed = installation;
            final String failure = error;
            runOnUiThread(() -> {
                if (destroyed) return;
                dismissProgress();
                if (installed != null) showInstalled(installed);
                else showMessage("Не удалось обновить", failure + "\nТекущая версия не изменена.");
            });
        });
    }

    private void showInstalled(GameUpdater.Installation installation) {
        AlertDialog dialog = showDialog(new AlertDialog.Builder(this)
                .setTitle("Обновление установлено")
                .setMessage("Версия " + installation.version + " проверена и сохранена.\nПредыдущая копия остаётся для отката.\nПерезапустите игру, чтобы открыть новую версию.")
                .setPositiveButton("ПЕРЕЗАПУСТИТЬ", (d, which) -> loadGame()));
        dialog.setCancelable(false);
        dialog.setCanceledOnTouchOutside(false);
    }

    private void confirmSwitchToPrevious(ContentRef previous) {
        showDialog(new AlertDialog.Builder(this)
                .setTitle("Сменить версию")
                .setMessage("Открыть версию " + previous.version + "?\nТекущая версия сохранится, настройки не изменятся.")
                .setPositiveButton("ПЕРЕКЛЮЧИТЬ", (dialog, which) -> switchToPrevious())
                .setNegativeButton("ОТМЕНА", null));
    }

    private void switchToPrevious() {
        if (!downloadRunning.compareAndSet(false, true)) return;
        showProgress("Переключаем версию…");
        networkExecutor.execute(() -> {
            String error = "";
            try {
                ContentRef current = currentRef(), previous = previousRef();
                if (!isUsable(previous)) throw new IOException("Предыдущая копия недоступна или повреждена.");
                writeRefs(previous, current);
                cleanupContentFiles();
            } catch (Exception e) {
                error = cleanError(e);
            } finally {
                downloadRunning.set(false);
            }
            final String failure = error;
            runOnUiThread(() -> {
                if (destroyed) return;
                dismissProgress();
                if (failure.isEmpty()) {
                    loadGame();
                    Toast.makeText(this, "Версия " + currentRef().version, Toast.LENGTH_SHORT).show();
                } else showMessage("Не удалось переключить", failure);
            });
        });
    }

    private boolean isOnline() {
        try {
            if (connectivityManager == null) connectivityManager = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            Network network = connectivityManager.getActiveNetwork();
            NetworkCapabilities capabilities = connectivityManager.getNetworkCapabilities(network);
            return capabilities != null && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return false;
        }
    }

    private void prepareForDialog() {
        if (webView != null) {
            webView.evaluateJavascript("try{if(game&&currentScreen===null)pauseGame();}catch(e){}", null);
        }
    }

    private AlertDialog showDialog(AlertDialog.Builder builder) {
        prepareForDialog();
        if (activeDialog != null && activeDialog.isShowing()) activeDialog.dismiss();
        AlertDialog dialog = builder.create();
        activeDialog = dialog;
        dialog.setOnDismissListener(d -> { if (activeDialog == dialog) activeDialog = null; });
        dialog.show();
        return dialog;
    }

    private void showMessage(String title, String message) {
        showDialog(new AlertDialog.Builder(this).setTitle(title).setMessage(message)
                .setPositiveButton("ЗАКРЫТЬ", null));
    }

    private void showProgress(String message) {
        dismissProgress();
        progressDialog = new ProgressDialog(this);
        progressDialog.setMessage(message);
        progressDialog.setIndeterminate(true);
        progressDialog.setCancelable(false);
        progressDialog.setCanceledOnTouchOutside(false);
        progressDialog.show();
    }

    private void dismissProgress() {
        if (progressDialog != null) {
            progressDialog.dismiss();
            progressDialog = null;
        }
    }

    private static String cleanError(Exception error) {
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) message = error.getClass().getSimpleName();
        message = message.replaceAll("[\\p{Cntrl}]", " ").trim();
        return message.length() > 300 ? message.substring(0, 300) : message;
    }

    private static String value(String value) { return value == null ? "" : value; }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript("try{!!handleBackAction()}catch(e){false}", value -> {
            if (!"true".equals(value)) {
                showDialog(new AlertDialog.Builder(this)
                        .setTitle("Storage №8763")
                        .setMessage("Выйти из приложения?")
                        .setPositiveButton("ВЫЙТИ", (dialog, which) -> finish())
                        .setNegativeButton("ОСТАТЬСЯ", null));
            }
        });
    }

    private void applyImmersiveMode() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersiveMode();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        applyImmersiveMode();
        if (webView != null) webView.onResume();
        try {
            if (connectivityManager == null) connectivityManager = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            // onPause() does not always have a matching onStop() (for example,
            // when a system dialog appears), so never register twice.
            if (connectivityManager != null && networkCallback != null) {
                try { connectivityManager.unregisterNetworkCallback(networkCallback); }
                catch (Exception e) { Log.w(TAG, "Старый NetworkCallback уже отключён", e); }
            }
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    if (resumed && SystemClock.elapsedRealtime() - lastAutoCheck > 60000) {
                        checkForUpdates(false, false);
                    }
                }
            };
            NetworkRequest request = new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build();
            connectivityManager.registerNetworkCallback(request, networkCallback);
        } catch (Exception e) {
            Log.w(TAG, "NetworkCallback недоступен", e);
        }
    }

    @Override
    protected void onPause() {
        resumed = false;
        if (webView != null) {
            webView.evaluateJavascript("try{if(game&&currentScreen===null)pauseGame();}catch(e){}", null);
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onStop() {
        try {
            if (connectivityManager != null && networkCallback != null) {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            }
        } catch (Exception e) {
            Log.w(TAG, "Не удалось отключить NetworkCallback", e);
        }
        networkCallback = null;
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        resumed = false;
        mainHandler.removeCallbacksAndMessages(null);
        dismissProgress();
        if (activeDialog != null) activeDialog.dismiss();
        scheduler.shutdownNow();
        networkExecutor.shutdownNow();
        if (webView != null) {
            webView.removeJavascriptInterface("StorageAndroid");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    /** Узкий мост: только сохранения игры, сведения о версии и запуск проверки. */
    private final class GameBridge {
        private boolean validKey(String key) {
            return "svalka_robots_settings_v1".equals(key)
                    || "svalka_robots_levels_v1".equals(key)
                    || "svalka_robots_draft_v1".equals(key);
        }

        @JavascriptInterface
        public boolean isAndroidShell() { return true; }

        @JavascriptInterface
        public String getString(String key, String fallback) {
            if (!validKey(key)) return fallback;
            return gamePrefs.getString(key, fallback);
        }

        @JavascriptInterface
        public boolean setString(String key, String value) {
            if (!validKey(key) || value == null || value.length() > 4 * 1024 * 1024) return false;
            return gamePrefs.edit().putString(key, value).commit();
        }

        @JavascriptInterface
        public boolean removeString(String key) {
            if (!validKey(key)) return false;
            return gamePrefs.edit().remove(key).commit();
        }

        @JavascriptInterface
        public String getContentInfo() { return contentInfo(); }

        @JavascriptInterface
        public void checkForUpdates(boolean manual) { MainActivity.this.checkForUpdates(manual); }
    }
}
