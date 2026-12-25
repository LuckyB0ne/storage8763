package ru.luckyb0ne.storage8763;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Загрузка и проверка внутреннего HTML. Android-классы здесь не используются. */
public final class GameUpdater {
    public static final int MAX_MANIFEST_BYTES = 64 * 1024;
    public static final int MAX_CONTENT_BYTES = 8 * 1024 * 1024;
    public static final String CONTENT_MARKER = "<!-- STORAGE8763-CONTENT-V1 -->";
    private static final String SITE_HOST = "luckyb0ne.github.io";
    private static final String MANIFEST_PATH = "/storage8763/version.json";
    private static final Pattern CONTENT_PATH = Pattern.compile("^/storage8763/strg_v([0-9]+)\\.html$");
    private static final Pattern SAVED_FILE = Pattern.compile("game-[0-9]+-[0-9a-f]{12}\\.html");

    public interface Transport {
        byte[] get(String url, int maxBytes) throws Exception;
    }

    /** Обычный HTTPS-транспорт. Перенаправления запрещены, чтобы адрес нельзя было незаметно подменить. */
    public static final class HttpTransport implements Transport {
        @Override
        public byte[] get(String url, int maxBytes) throws Exception {
            requireRemoteUrl(url);
            HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
            try {
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(20000);
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setRequestProperty("User-Agent", "Storage8763-Android/1");
                connection.setRequestProperty("Accept", "application/json, text/html;q=0.9, */*;q=0.1");
                connection.setRequestProperty("Cache-Control", "no-cache");
                int status = connection.getResponseCode();
                if (status >= 300 && status < 400) {
                    throw new IOException("Перенаправление обновления запрещено (HTTP " + status + ")");
                }
                if (status != HttpURLConnection.HTTP_OK) {
                    throw new IOException("GitHub ответил HTTP " + status);
                }
                try (InputStream input = connection.getInputStream();
                     ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[8192];
                    int total = 0, read;
                    while ((read = input.read(buffer)) != -1) {
                        total += read;
                        if (total > maxBytes) throw new IOException("Слишком большой ответ: лимит " + maxBytes + " байт");
                        output.write(buffer, 0, read);
                    }
                    return output.toByteArray();
                }
            } finally {
                connection.disconnect();
            }
        }
    }

    public static final class Manifest {
        public final int contentCode;
        public final int minShellCode;
        public final String version;
        public final String url;
        public final String sha256;
        public final long bytes;
        public final String notes;

        Manifest(int contentCode, int minShellCode, String version, String url,
                 String sha256, long bytes, String notes) {
            this.contentCode = contentCode;
            this.minShellCode = minShellCode;
            this.version = version;
            this.url = url;
            this.sha256 = sha256;
            this.bytes = bytes;
            this.notes = notes;
        }
    }

    public static final class Installation {
        public final File file;
        public final int contentCode;
        public final String version;
        public final String sha256;
        public final long bytes;

        Installation(File file, int contentCode, String version, String sha256, long bytes) {
            this.file = file;
            this.contentCode = contentCode;
            this.version = version;
            this.sha256 = sha256;
            this.bytes = bytes;
        }
    }

    private final Transport transport;

    public GameUpdater(Transport transport) {
        if (transport == null) throw new IllegalArgumentException("transport == null");
        this.transport = transport;
    }

    public Manifest fetchManifest(String url) throws Exception {
        requireManifestUrl(url);
        return parseManifest(transport.get(url, MAX_MANIFEST_BYTES));
    }

    public static Manifest parseManifest(byte[] bytes) throws IOException {
        try {
            String text = decodeUtf8(bytes);
            JSONObject json = new JSONObject(text);
            int contentCode = json.getInt("contentCode");
            int minShellCode = json.getInt("minShellCode");
            String version = json.getString("version");
            String url = json.getString("url");
            String sha256 = json.getString("sha256");
            long size = json.getLong("bytes");
            String notes = json.optString("notes", "");
            if (contentCode < 1 || contentCode > 1000000) throw new IOException("Неверный contentCode");
            if (minShellCode < 1 || minShellCode > 1000000) throw new IOException("Неверный minShellCode");
            if (!version.matches("[0-9]+\\.[0-9]+") || version.length() > 20) throw new IOException("Неверный номер версии");
            if (!sha256.matches("[0-9a-f]{64}")) throw new IOException("Неверный SHA-256");
            if (size < 1024 || size > MAX_CONTENT_BYTES) throw new IOException("Неверный размер HTML");
            requireContentUrl(url, contentCode);
            notes = cleanNote(notes);
            return new Manifest(contentCode, minShellCode, version, url, sha256, size, notes);
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("Некорректный version.json: " + cleanNote(e.getMessage()), e);
        }
    }

    /** Скачивает во временный файл, проверяет всё и только потом атомарно переименовывает его. */
    public Installation download(Manifest manifest, File directory) throws Exception {
        if (manifest == null) throw new IllegalArgumentException("manifest == null");
        requireContentUrl(manifest.url, manifest.contentCode);
        byte[] bytes = transport.get(manifest.url, MAX_CONTENT_BYTES);
        if (bytes.length != manifest.bytes) {
            throw new IOException("Размер HTML не совпадает с манифестом: " + bytes.length + " вместо " + manifest.bytes);
        }
        String actualHash = sha256(bytes);
        if (!actualHash.equals(manifest.sha256)) throw new IOException("SHA-256 HTML не совпадает с манифестом");
        validateGameHtml(bytes, manifest);
        if (!directory.isDirectory() && !directory.mkdirs() && !directory.isDirectory()) {
            throw new IOException("Не удалось создать папку обновлений");
        }
        String name = "game-" + manifest.contentCode + "-" + manifest.sha256.substring(0, 12) + ".html";
        File target = new File(directory, name);
        if (target.exists()) {
            if (sha256File(target).equals(manifest.sha256)) {
                return new Installation(target, manifest.contentCode, manifest.version, manifest.sha256, bytes.length);
            }
            throw new IOException("Повреждён существующий файл обновления");
        }
        File temporary = File.createTempFile(".game-", ".tmp", directory);
        boolean renamed = false;
        boolean verified = false;
        try {
            try (FileOutputStream output = new FileOutputStream(temporary)) {
                output.write(bytes);
                output.getFD().sync();
            }
            renamed = temporary.renameTo(target);
            if (!renamed && !target.isFile()) throw new IOException("Не удалось сохранить обновление");
            if (!sha256File(target).equals(manifest.sha256)) throw new IOException("Файл после сохранения повреждён");
            verified = true;
            return new Installation(target, manifest.contentCode, manifest.version, manifest.sha256, bytes.length);
        } finally {
            // A failed post-rename check must not leave a corrupt file that a
            // later launch could mistake for an installed update.
            if (!verified && renamed && target.exists()) target.delete();
            if (!renamed && temporary.exists()) temporary.delete();
        }
    }

    public static void validateGameHtml(byte[] bytes, Manifest manifest) throws IOException {
        String html = decodeUtf8(bytes);
        if (!html.contains(CONTENT_MARKER)) throw new IOException("Это не контент Storage №8763");
        if (!html.contains("StorageAndroid") || !html.contains("handleBackAction")) {
            throw new IOException("HTML не поддерживает Android-оболочку");
        }
        String version = "GAME_VERSION\\s*=\\s*['\"]" + Pattern.quote(manifest.version) + "['\"]";
        String code = "GAME_CONTENT_CODE\\s*=\\s*" + manifest.contentCode + "\\b";
        if (!Pattern.compile(version).matcher(html).find() || !Pattern.compile(code).matcher(html).find()) {
            throw new IOException("Версия внутри HTML не совпадает с манифестом");
        }
    }

    public static boolean isUsableFile(File directory, String name, String expectedHash) {
        try {
            if (name == null || !SAVED_FILE.matcher(name).matches() || expectedHash == null) return false;
            File file = new File(directory, name);
            if (!file.getCanonicalFile().getParentFile().equals(directory.getCanonicalFile())) return false;
            return file.isFile() && sha256File(file).equals(expectedHash);
        } catch (Exception e) {
            return false;
        }
    }

    public static String sha256File(File file) throws IOException {
        try (InputStream input = new FileInputStream(file)) {
            MessageDigest digest = messageDigest();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) digest.update(buffer, 0, read);
            return hex(digest.digest());
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("SHA-256 недоступен", e);
        }
    }

    public static String sha256(byte[] bytes) throws IOException {
        try {
            return hex(messageDigest().digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("SHA-256 недоступен", e);
        }
    }

    private static MessageDigest messageDigest() throws NoSuchAlgorithmException {
        return MessageDigest.getInstance("SHA-256");
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) result.append(String.format(Locale.US, "%02x", b & 0xff));
        return result.toString();
    }

    private static String decodeUtf8(byte[] bytes) throws IOException {
        try {
            return StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException e) {
            throw new IOException("HTML и манифест должны быть в UTF-8", e);
        }
    }

    private static void requireManifestUrl(String url) throws IOException {
        URI uri = uri(url);
        if (!SITE_HOST.equals(uri.getHost()) || !MANIFEST_PATH.equals(uri.getPath())) {
            throw new IOException("Неизвестный адрес манифеста");
        }
    }

    private static void requireContentUrl(String url, int contentCode) throws IOException {
        URI uri = uri(url);
        Matcher matcher = CONTENT_PATH.matcher(uri.getPath() == null ? "" : uri.getPath());
        if (!SITE_HOST.equals(uri.getHost()) || !matcher.matches()) {
            throw new IOException("Неизвестный адрес HTML");
        }
        try {
            if (Integer.parseInt(matcher.group(1)) != contentCode) throw new IOException("Файл и contentCode различаются");
        } catch (NumberFormatException e) {
            throw new IOException("Неверный номер файла", e);
        }
    }

    private static void requireRemoteUrl(String url) throws IOException {
        URI uri = uri(url);
        String path = uri.getPath() == null ? "" : uri.getPath();
        if (!SITE_HOST.equals(uri.getHost())
                || (!MANIFEST_PATH.equals(path) && !CONTENT_PATH.matcher(path).matches())) {
            throw new IOException("Разрешён только наш GitHub Pages");
        }
    }

    private static URI uri(String url) throws IOException {
        if (url == null) throw new IOException("Некорректный URL");
        try {
            URI uri = URI.create(url);
            if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                    || uri.getQuery() != null || uri.getFragment() != null
                    || (uri.getPort() != -1 && uri.getPort() != 443)) {
                throw new IOException("Нужен прямой HTTPS-адрес без query и fragment");
            }
            return uri;
        } catch (RuntimeException e) {
            throw new IOException("Некорректный URL", e);
        }
    }

    private static String cleanNote(String value) {
        if (value == null) return "";
        String cleaned = value.replaceAll("[\\p{Cntrl}]", " ").trim();
        return cleaned.length() > 500 ? cleaned.substring(0, 500) : cleaned;
    }
}
