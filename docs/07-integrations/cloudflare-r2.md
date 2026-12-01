# Cloudflare R2 (lưu trữ ảnh)

Ảnh đại diện, logo và ảnh bìa công ty, banner trang chủ lưu trên Cloudflare R2. File CV **không** lưu trên R2: chúng vẫn ở volume private `/app/storage` trên VPS. Module: [files](../03-modules/files.md).

## Luồng

```text
Trình duyệt ── POST /files/upload-intents ──▶ Backend (quyền, loại file, dung lượng) ── presigned PUT 5 phút
Trình duyệt ── PUT file ───────────────────▶ bucket uploads (private), key tmp/<folder>/<uploadId>
Trình duyệt ── POST .../<uploadId>/complete ▶ Backend: đọc file, kiểm tra, sharp (xoay, xóa metadata, resize)
                                                └▶ bucket media (public), key images/<folder>/<uuid>.<jpg|webp>
```

- Object public có `Cache-Control: public, max-age=31536000, immutable` và metadata `owner=<userId>`. Thay ảnh luôn tạo key mới nên không cần purge cache.
- Ảnh đại diện lưu JPEG (thư viện xuất CV PDF không đọc được WebP), còn lại lưu WebP.
- Database giữ nguyên cách lưu: tên file cho logo, ảnh bìa, banner; URL đầy đủ cho ảnh đại diện.
- File trong `tmp/` bị xóa bởi lifecycle rule sau 1 ngày. Ảnh không còn được tham chiếu bị cron 02:00 (logo, ảnh bìa) và 02:30 (ảnh đại diện) xóa sau 24 giờ; cron dừng nếu database trả về 0 tham chiếu trong khi bucket có file.

## Bucket

| Bucket | Public | CORS | Lifecycle |
|---|---|---|---|
| `devlink-uploads-dev` | Không | `PUT`, header `content-type`, từ `http://localhost:3000` và `https://devlink.duydq.cloud` | `tmp/` xóa sau 1 ngày |
| `devlink-media-dev` | URL `r2.dev` (chỉ dev) | `GET` từ hai origin trên | không |
| `devlink-uploads-prod` | Không | `PUT`, header `content-type`, từ `https://devlink.duydq.cloud` | `tmp/` xóa sau 1 ngày |
| `devlink-media-prod` | Custom domain `media.devlink.duydq.cloud` | `GET` từ `https://devlink.duydq.cloud` | không |

Tạo bucket: R2 → **Create bucket** (Location Automatic, Standard), rồi cấu hình CORS và lifecycle trong tab **Settings**. Không dùng bucket của dự án khác trong cùng tài khoản. Không bật public access cho bucket `uploads`.

CORS của bucket uploads (production):

```json
[{ "AllowedOrigins": ["https://devlink.duydq.cloud"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
```

CORS của bucket media (production):

```json
[{ "AllowedOrigins": ["https://devlink.duydq.cloud"], "AllowedMethods": ["GET"], "MaxAgeSeconds": 86400 }]
```

CORS không phải là phân quyền: quyền tải lên do presigned URL và backend quyết định.

## API token

R2 → **Manage API tokens** → **Create Account API token**:

- Permission: **Object Read & Write**.
- **Apply to specific buckets only**: đúng hai bucket (uploads và media) của một môi trường.
- Mỗi môi trường một token. Không dùng Global API Key.

Secret chỉ hiện một lần. Chép Access Key ID và Secret Access Key vào file env của backend, không gửi qua chat, không commit.

**Xoay vòng:** tạo token mới → cập nhật `.env.production` → `./scripts/deploy.sh` → tải thử một ảnh → thu hồi token cũ.

## Domain

R2 chỉ gắn custom domain khi domain là một zone trong cùng tài khoản Cloudflare.

1. Cloudflare → thêm zone `duydq.cloud` (gói Free). Bản quét tự động bỏ sót bản ghi: đối chiếu với **toàn bộ** danh sách tại nhà đăng ký (xem hết các trang), kể cả subdomain của dự án khác. So sánh bản ghi được import với bản ghi thật (apex, `www`, `devlink` trỏ Vercel; `api` trỏ VPS; `docs.devlink` trỏ GitHub Pages) và kiểm tra có bản ghi mail nào không.
2. Đặt tất cả bản ghi cũ ở chế độ **DNS only** (mây xám) để Vercel, Let's Encrypt của Caddy và GitHub Pages không bị ảnh hưởng.
3. Đổi nameserver tại nhà đăng ký sang hai nameserver Cloudflare cấp, chờ zone **Active**.
4. R2 → `devlink-media-prod` → Settings → Custom Domains → `media.devlink.duydq.cloud`, chờ trạng thái **Active** và chứng chỉ hợp lệ.

URL `r2.dev` bị giới hạn tốc độ và không có cache: không dùng cho production.

## Biến môi trường (backend)

Danh sách và mặc định: [environment-variables](../14-reference/environment-variables.md#lưu-trữ-ảnh-cloudflare-r2). Sáu biến `R2_*` và `MEDIA_BASE_URL` là bắt buộc: thiếu thì backend không khởi động. Frontend cần `NEXT_PUBLIC_MEDIA_URL` và `NEXT_PUBLIC_UPLOAD_ORIGIN` (`https://<bucket uploads>.<account id>.r2.cloudflarestorage.com`: presigned URL đặt tên bucket ở subdomain, thiếu phần này thì CSP chặn `PUT`), cả hai không phải bí mật.

## Giới hạn RAM khi xử lý ảnh

Container backend có `mem_limit: 450m` và dùng khoảng 210 MB khi rảnh. JPEG progressive, PNG interlaced và GIF phải giải nén toàn bộ vào RAM, nên dung lượng file nhỏ không nói lên chi phí: ở 40 triệu điểm ảnh, một file dưới 2 MB làm container bị OOM-kill, và hai file PNG interlaced xử lý cùng lúc cũng vậy.

Vì thế mặc định là `IMAGE_MAX_INPUT_PIXELS=17000000` và `IMAGE_PROCESSING_CONCURRENCY=1`. PNG interlaced 16-bit bị từ chối (`422`) vì chiếm gần hết phần RAM còn lại. Yêu cầu đến sau chờ tối đa 10 giây rồi nhận `503`. Chỉ tăng hai giá trị này khi đã tăng `mem_limit` và đo lại với các loại ảnh trên.

## Kiểm tra kết nối

Trong môi trường dev, với `.env` trỏ tới bucket **dev**:

```bash
npm run smoke:r2
```

Script tải một ảnh qua presigned URL, kiểm tra upload sai dung lượng bị `403`, xử lý ảnh, đọc ảnh qua URL public rồi dọn file.

## Migration ảnh cũ

Script [images-to-r2.ts](../../src/databases/migrations/images-to-r2.ts) copy `public/images/{avatar,company,banner}` sang bucket media **cùng key**, nên logo, ảnh bìa và banner không cần sửa database. Chỉ ba field ảnh đại diện (lưu URL đầy đủ) được viết lại.

- Không có `--apply` thì không ghi gì. Phần kiểm tra tham chiếu (file thiếu, file thừa, giá trị lạ, URL `/images/` ở host khác) luôn chạy.
- Copy nguyên byte, kiểm tra lại bằng kích thước và MD5; file đã có thì bỏ qua, nên chạy lại để tiếp tục.
- Không bao giờ xóa file trên đĩa.
- Chỉ viết lại URL khi file có cả trên đĩa lẫn trên R2.
- Báo cáo JSON ghi ở `storage/images-to-r2-<thời gian>.json`. Exit code 1 nghĩa là có file copy lỗi (xem `copy.failed`; file không phải ảnh bị từ chối).

### Chạy trên production

Đẩy tag `v*` sẽ **deploy ngay**, nên bước copy phải chạy **trước** khi gắn tag, bằng image build thủ công từ `main`.

Trước đó: bucket prod, token, domain đã sẵn sàng; thêm các biến `R2_*` và `MEDIA_BASE_URL=https://media.devlink.duydq.cloud` vào `.env.production`; PR frontend sẵn sàng để merge nhưng **chưa** merge.

1. Merge backend vào `main`, rồi GitHub → Actions → **Docker Publish** → **Run workflow** trên `main` (build và đẩy image tag `sha-<short>`, không deploy).
2. Trên VPS, trong thư mục repo:

   ```bash
   git pull --ff-only origin main
   ./scripts/backup-mongo.sh
   export IMAGE_TAG=sha-<short>
   COMPOSE="docker compose -f docker-compose.prod.yml --env-file .env.production"
   $COMPOSE pull backend
   ```

3. Dry run, rồi đọc báo cáo:

   ```bash
   $COMPOSE run --rm --no-deps backend node dist/databases/migrations/images-to-r2.js --copy
   $COMPOSE exec backend ls storage
   ```

4. Copy thật, lặp lại đến khi `failed=0` (hoặc chỉ còn file đã xác nhận là hỏng):

   ```bash
   $COMPOSE run --rm --no-deps backend node dist/databases/migrations/images-to-r2.js --copy --apply
   unset IMAGE_TAG
   ```

5. Gắn tag release `vX.Y.Z` (CI tự deploy), chờ readiness, rồi **merge ngay** PR frontend (đặt biến `NEXT_PUBLIC_*` trên Vercel trước). Giữa hai bước, ảnh mới tải lên chưa hiện trên frontend cũ.
6. Trên VPS, copy lại các file backend cũ ghi trong lúc deploy:

   ```bash
   COMPOSE="docker compose -f docker-compose.prod.yml --env-file .env.production"
   $COMPOSE run --rm --no-deps backend node dist/databases/migrations/images-to-r2.js --copy --apply
   ```

7. Viết lại URL ảnh đại diện (chạy không có `--apply` trước để xem số lượng):

   ```bash
   $COMPOSE run --rm --no-deps backend node dist/databases/migrations/images-to-r2.js \
     --rewrite-avatars \
     --from https://api.duydq.cloud/images/avatar/ \
     --to https://media.devlink.duydq.cloud/images/avatar/ \
     --apply
   ```

8. Kiểm tra: trang chủ (banner), danh sách và chi tiết việc làm, công ty, hồ sơ, màn quản trị công ty và banner, tải ảnh mới, xuất CV PDF.

`--from` phải khớp đúng URL đang lưu trong database. Dòng `legacyBase` trong báo cáo cho biết giá trị script suy ra từ `API_DOMAIN`; mục `otherImageUrls` liệt kê URL ảnh ở host khác cần chạy thêm một lần `--rewrite-avatars` với prefix đó.

Giữ volume `uploads` và static serving (`useStaticAssets`) ít nhất 30 ngày. Gỡ chúng là một thay đổi riêng, sau khi đã sao lưu và xác nhận.

## Rollback

1. Frontend: bỏ `NEXT_PUBLIC_MEDIA_URL` và revert PR upload, deploy lại.
2. Backend: đặt lại `IMAGE_TAG` cũ ([rollback](../11-operations/rollback.md)). Image cũ đọc ảnh từ đĩa, file cũ vẫn còn.
3. Ảnh đại diện: chạy bước 7 với `--from` và `--to` đổi chỗ. Image cũ không có script này, nên chạy bằng image mới (`IMAGE_TAG=<tag mới> $COMPOSE run --rm --no-deps backend ...`). Ảnh tải lên sau khi chuyển đổi không có trên đĩa nên được giữ URL R2.

**Giới hạn:** logo, ảnh bìa và banner tải lên **sau** khi chuyển đổi chỉ có trên R2, backend và frontend cũ không hiển thị được. Muốn giữ, copy `images/` từ bucket media về volume `uploads` (ví dụ bằng rclone) trước khi bỏ R2.

## Sao lưu

Khi có `BACKUP_REMOTE`, `scripts/backup-mongo.sh` đồng bộ bucket media sang remote mã hóa bằng `scripts/r2-media.sh`; object đã xóa được giữ 30 ngày. Chi tiết và cách khôi phục: [Sao lưu và khôi phục](../11-operations/backup-and-recovery.md#ảnh-trên-r2-scriptsr2-mediash). Bucket uploads chỉ chứa file tạm nên không sao lưu.

## Xử lý lỗi

| Triệu chứng | Kiểm tra |
|---|---|
| Backend không khởi động, báo thiếu biến | Sáu biến `R2_*`/`MEDIA_BASE_URL`; `MEDIA_BASE_URL` không có `/` ở cuối |
| `PUT` bị lỗi CORS | Origin trong CORS bucket uploads khớp chính xác; chỉ gửi header `content-type` |
| `PUT` trả `403` | Content-Type hoặc dung lượng khác lúc tạo phiên; URL quá 5 phút; đồng hồ lệch |
| `complete` trả `404` | Phiên hết hạn, đã hoàn tất, hoặc của người dùng khác |
| `complete` trả `400` "Chưa nhận được tệp" | `PUT` chưa xong hoặc sang bucket khác |
| `complete` trả `422` | File hỏng, không đúng loại, quá kích thước hoặc quá số điểm ảnh |
| `complete` trả `503` | Hàng chờ xử lý ảnh đầy (`IMAGE_PROCESSING_CONCURRENCY`) |
| Ảnh `404` trên domain media | Custom domain chưa Active, hoặc file chưa được migrate (bước 4, 6) |
| CV PDF không có ảnh đại diện | Ảnh cũ là WebP hoặc GIF: tải lại ảnh |
