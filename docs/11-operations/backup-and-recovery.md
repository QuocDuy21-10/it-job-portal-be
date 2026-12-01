# Sao lưu, khôi phục và rollback

Tình trạng hiện có: [`scripts/backup-mongo.sh`](../../scripts/backup-mongo.sh) sao lưu MongoDB + `uploads` + `cv_storage` hằng đêm (cron 03:00 trên VPS), giữ 7 ngày trên VPS và đẩy bản **mã hóa** lên Google Drive (rclone `crypt`, giữ 30 ngày). [`scripts/restore-mongo.sh`](../../scripts/restore-mongo.sh) khôi phục một lần chạy theo mốc thời gian. Ảnh trên Cloudflare R2 được đồng bộ sang cùng remote bằng [`scripts/r2-media.sh`](../../scripts/r2-media.sh), xem [Ảnh trên R2](#ảnh-trên-r2-scriptsr2-mediash). Cả hai đã chạy thử trên một compose kiểm tra cục bộ (sao lưu, xóa dữ liệu, tải từ remote mã hóa và khôi phục); trên VPS thật `Chưa xác minh` cho tới khi làm xong phần [Thiết lập một lần](#thiết-lập-một-lần-trên-vps).

## Cần sao lưu gì

| Dữ liệu | Nơi | Tầm quan trọng |
|---|---|---|
| MongoDB | volume `mongodb_data` | Toàn bộ dữ liệu nghiệp vụ, **bắt buộc** |
| Ảnh (đại diện, logo, bìa, banner) | bucket media trên Cloudflare R2 | Database chỉ lưu tên file hoặc URL; thiếu object thì ảnh không hiện |
| Ảnh cũ trước khi chuyển sang R2 | volume `uploads` tại `/app/public/images` | Giữ để rollback; không nhận file mới |
| File CV | volume `cv_storage` tại `/app/storage` | CV ứng viên (dữ liệu cá nhân). Chỉ đọc qua `GET /resumes/:id/file`; **bắt buộc** sao lưu và giới hạn quyền đọc bản sao lưu |
| Redis | volume `redis_data` (AOF) | Hàng đợi chờ xử lý (kể cả lịch xóa tài khoản), quota, cache danh sách. Có thể tái tạo phần lớn, nhưng việc đang chờ sẽ mất |
| `.env.production` | VPS | Bí mật; lưu riêng và an toàn, **không** để chung với sao lưu dữ liệu |
| `Caddyfile`, chứng chỉ TLS | Repository và volume `caddy_data` | `Caddyfile` có trong git; chứng chỉ tự cấp lại được nên không cần sao lưu |

Token hủy xóa tài khoản (`CACHE_MANAGER`) và token đặt lại mật khẩu nằm trong Redis (AOF bật), không có trong bản sao lưu MongoDB; sau khi khôi phục sang VPS mới, các link đã gửi qua email sẽ không còn dùng được.

## Sao lưu: `scripts/backup-mongo.sh`

Mỗi lần chạy dùng một mốc thời gian `TS` (`YYYY-MM-DD-HHMM`) và tạo trong `backups/`:

| File | Nội dung | Cách tạo |
|---|---|---|
| `mongo-$TS.archive.gz` | Toàn bộ MongoDB | `mongodump --archive --gzip` trong container `mongodb` |
| `uploads-$TS.tgz` | `/app/public/images` | `tar czf -` trong container `backend` |
| `cv-$TS.tgz` | `/app/storage` | `tar czf -` trong container `backend` |

- Dump là cách xuất dữ liệu nhất quán khi DB đang chạy; không chép thẳng thư mục `/data/db`.
- Mỗi lần chạy ghi **một dòng có thời gian** vào `backups/backup.log`, ví dụ `2026-11-15 03:00:12 +0700 OK 2026-11-15-0300 mongo=12M uploads=40M cv=8M`, sau đó `... OK ... offsite gdrive-crypt:job-portal-be`. Lỗi ghi `FAIL <TS> dump` hoặc `FAIL <TS> offsite`.
- Dump lỗi giữa chừng thì file dở dang bị xóa. Đẩy offsite lỗi thì bản trên VPS vẫn giữ và script thoát mã 1.
- Có `BACKUP_REMOTE` thì `rclone copy backups/ "$BACKUP_REMOTE"` (bỏ qua `backup.log`) rồi xóa trên remote các bản cũ hơn 30 ngày. Trên VPS giữ 7 ngày.
- Sau đó, nếu `.env.production` có `R2_MEDIA_BUCKET`, đồng bộ bucket ảnh và ghi thêm dòng `OK <TS> media <remote>-media` hoặc `FAIL <TS> media ...`. Không có `BACKUP_REMOTE` (ví dụ lúc deploy) thì ảnh không được đồng bộ.

Kiểm tra nhanh: `tail backups/backup.log` và `rclone ls gdrive-crypt:job-portal-be`.

## Ảnh trên R2: `scripts/r2-media.sh`

```bash
./scripts/r2-media.sh backup  gdrive-crypt:job-portal-be-media   # cron gọi qua backup-mongo.sh
./scripts/r2-media.sh restore gdrive-crypt:job-portal-be-media   # chép lại object còn thiếu
```

- Đích là thư mục cạnh `BACKUP_REMOTE`, thêm hậu tố `-media` (cùng remote `crypt`, nên được mã hóa). Không cần cấu hình thêm trên VPS.
- Script đọc `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_MEDIA_BUCKET` từ `.env.production` và cấu hình rclone qua biến môi trường: khóa không nằm trong tham số lệnh hay `rclone.conf`. Backup chỉ đọc từ bucket.
- Chỉ chép object mới. Object đã bị xóa khỏi bucket được chuyển sang `<đích>-deleted/<ngày>` và xóa hẳn sau 30 ngày, cùng thời hạn với các bản sao lưu khác (kể cả ảnh của tài khoản đã xóa).
- Bucket không liệt kê được object nào trong khi bản sao đang có file thì script dừng và báo lỗi, không đụng vào bản sao.
- Khôi phục chỉ thêm object còn thiếu, không ghi đè, và đặt lại `Cache-Control`. `Content-Type` suy từ đuôi file; metadata `owner` **không** được giữ, nên HR không gán lại được một ảnh đã khôi phục cho công ty khác (ảnh đang dùng không bị ảnh hưởng).
- Kiểm tra script sau khi sửa: `docker run --rm -v "$PWD:/app" --entrypoint sh rclone/rclone /app/scripts/r2-media.test.sh`.

Mất toàn bộ bucket: tạo lại bucket, CORS và custom domain ([Cloudflare R2](../07-integrations/cloudflare-r2.md)), rồi chạy `restore`.

## Thiết lập một lần trên VPS

1. Cài rclone: `curl https://rclone.org/install.sh | sudo bash`.
2. VPS không có trình duyệt, nên trên **Mac** chạy `rclone authorize "drive"`, đăng nhập Google rồi chép đoạn token JSON in ra.
3. Trên VPS chạy `rclone config`:
   - `n` → tên `gdrive`, loại `drive`, scope `drive.file`, khi hỏi auto config trả lời `n` và dán token ở bước 2.
   - `n` → tên `gdrive-crypt`, loại `crypt`, remote `gdrive:job-portal-backups`, mã hóa tên file `standard`, đặt mật khẩu (và salt) mạnh.
4. **Lưu mật khẩu crypt (và salt) vào password manager.** Chúng chỉ nằm trong `~/.config/rclone/rclone.conf` trên VPS; mất VPS mà không có mật khẩu thì bản trên Drive không giải mã được. Nên lưu luôn một bản `rclone.conf`.
5. Chạy thử: `BACKUP_REMOTE=gdrive-crypt:job-portal-be ./scripts/backup-mongo.sh` rồi `rclone ls gdrive-crypt:job-portal-be`. Trên giao diện Google Drive chỉ thấy tên file đã mã hóa.
6. Sửa cron (`crontab -e`):

```cron
0 3 * * * BACKUP_REMOTE=gdrive-crypt:job-portal-be /opt/job-portal-be/scripts/backup-mongo.sh >/dev/null 2>>/opt/job-portal-be/backups/backup.log
```

## Khôi phục: `scripts/restore-mongo.sh <TS>`

```bash
ls backups/                                   # hoặc: rclone ls gdrive-crypt:job-portal-be
./scripts/restore-mongo.sh 2026-11-15-0300    # bản có trên VPS
BACKUP_REMOTE=gdrive-crypt:job-portal-be ./scripts/restore-mongo.sh 2026-11-15-0300   # VPS mới: tải về trước
```

- Script hỏi và chỉ chạy khi gõ `yes`, vì `mongorestore --drop` xóa từng collection trước khi nạp lại.
- Chỉ khôi phục database ứng dụng (`--nsInclude="$MONGO_INITDB_DATABASE.*"`), không ghi đè `admin`, nên VPS mới giữ mật khẩu root của chính nó.
- Sau đó giải nén `uploads` và `cv` vào container `backend`. Bản sao lưu cũ chỉ có Mongo thì bỏ qua phần file.
- Dựng lại trên VPS mới: clone repo, tạo `.env.production`, `./scripts/deploy.sh`, làm bước 1–3 của phần thiết lập (dùng lại mật khẩu crypt đã lưu), rồi chạy lệnh khôi phục ở trên.

Lưu ý sau khi khôi phục:

- Mongoose tạo lại index khi khởi động; kiểm tra TTL và unique ([database-overview](../04-database/database-overview.md#known-limitation-khai-báo-index-trùng-key-pattern)).
- Phiên (`sessions`) trong bản sao lưu có thể đã hết hạn.
- Dữ liệu của tài khoản đã xóa sau thời điểm sao lưu sẽ xuất hiện lại trong bản khôi phục; cần xử lý theo chính sách bảo vệ dữ liệu ([data-protection](../08-security/data-protection.md#sao-lưu)).

## Mục tiêu khôi phục

Repository **không định nghĩa** RPO (lượng dữ liệu chấp nhận mất) hay RTO (thời gian khôi phục). Với cron hằng đêm, dữ liệu tối đa một ngày có thể mất; đây là hệ quả của lịch, không phải cam kết.

## Sự cố thường gặp

| Sự cố | Hậu quả | Cách giảm thiểu |
|---|---|---|
| Mất Redis | Mất hàng đợi chờ, quota, cache; lịch xóa tài khoản mất nên người đã yêu cầu xóa không bị xóa | AOF đã bật; sao lưu volume `redis_data`; yêu cầu người dùng gửi lại |
| Mất volume `uploads` | Bản ghi trỏ tới file không còn | Sao lưu volume định kỳ |
| Mất volume `cv_storage` | Hồ sơ không mở được file CV | Sao lưu volume định kỳ |
| Backend khởi động lại | Mất token trong bộ nhớ; việc đang chạy được BullMQ xử lý theo cơ chế của thư viện | Cho người dùng yêu cầu lại link |
| Lỗi khi đồng bộ nguồn | Dữ liệu tin ngoài không đổi; không mất | Kiểm tra `crawl_runs` |

## Rollback

Xem [Deploy và rollback](rollback.md). Luôn sao lưu MongoDB và `uploads` trước khi deploy; khôi phục bản sao lưu là biện pháp cuối vì mất dữ liệu ghi sau thời điểm đó.

## Future Improvement

Đề xuất, chưa có: cảnh báo khi `backup.log` có `FAIL` hoặc không có dòng mới quá 1 ngày, kiểm tra khôi phục định kỳ, sao lưu `redis_data`, và ghi RPO/RTO.
