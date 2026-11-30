# Biến môi trường

Tham chiếu mọi biến môi trường trong [.env.example](../../.env.example) và các biến mà code đọc thêm. **Không có giá trị thật nào** trong tài liệu này; không đọc file `.env`. Cột "Mặc định" là giá trị trong code khi không đặt biến.

Cách nạp: `ConfigModule.forRoot({ envFilePath: '.env', isGlobal: true, validate: validateEnv })` ([app.module.ts](../../src/app.module.ts)). Biến đặt trong môi trường tiến trình được ưu tiên hơn file `.env`. Hàm kiểm tra [env.validation.ts](../../src/config/env.validation.ts) kiểm tra **tồn tại**; riêng `METRICS_PORT` được kiểm tra định dạng.

Ký hiệu cột "Bắt buộc": `Boot` = thiếu thì ứng dụng không khởi động; `Prod` = bắt buộc thêm ở `NODE_ENV=production`; `Seed` = bắt buộc khi chạy `npm run seed`; `Compose` = bắt buộc bởi `docker-compose.prod.yml`; `Không` = tùy chọn.

## Ứng dụng

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `PORT` | Không | `8081` | Cổng HTTP |
| `API_DOMAIN` | Production | trống | Tên miền public của API (Caddy dùng để xin chứng chỉ). Script migration ảnh dùng nó để nhận ra URL ảnh cũ `https://<API_DOMAIN>/images/...` (trống thì `http://localhost:<PORT>`) |
| `NODE_ENV` | Không | `development` | `production` bật cookie `Secure`, tắt Swagger, log JSON, yêu cầu thêm biến |
| `FE_URL` | Prod | `http://localhost:3000` | Liên kết trong email; danh sách CORS khi không có `CORS_ORIGINS` |
| `CORS_ORIGINS` | Prod | rơi về `FE_URL` | Danh sách origin cho phép, cách nhau bằng dấu phẩy |
| `TRUST_PROXY` | Production | không đặt | Số bước proxy tin cậy (số nguyên) hoặc giá trị Express; cần khi chạy sau nginx |
| `SWAGGER_ENABLED` | Không | tắt ở production | `true` để mở Swagger ở production |
| `IMAGE_TAG` | Không | `latest` | Chỉ dùng bởi `docker-compose.prod.yml` (tag image backend); đặt trong `.env.production`, xem [rollback](../11-operations/rollback.md) |

## Log và giám sát

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `LOG_LEVEL` | Không | `info` (production), `debug` | Mức log pino |
| `SENTRY_DSN` | Không | trống: tắt Sentry | Đích báo lỗi |
| `SENTRY_TRACES_SAMPLE_RATE` | Không | `0` | Tỷ lệ trace |
| `METRICS_PORT` | Không | trống: tắt | Port server `/metrics` nội bộ; phải là số nguyên 1–65535. Compose production đặt `9464` |

## MongoDB

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `MONGO_URL` | Boot | không | Chuỗi kết nối. Compose prod ghi đè bằng URL dựng từ các biến `MONGO_INITDB_*` |
| `MONGO_INITDB_ROOT_USERNAME` | Compose | `root` (compose dev) | Khởi tạo tài khoản root của container |
| `MONGO_APP_USERNAME`, `MONGO_APP_PASSWORD` | Không | trống: dùng root | User mà backend dùng để kết nối ở production (`readWrite` + `dbAdmin` trên database của app), xem [production-security-checklist](../08-security/production-security-checklist.md) |
| `MONGO_INITDB_ROOT_PASSWORD` | Compose | `123456` (compose dev) | Mật khẩu root; production phải đặt mạnh, dạng hex để không phá URI |
| `MONGO_INITDB_DATABASE` | Không | `my-job-portal` | Tên database |

Ứng dụng không đọc ba biến `MONGO_INITDB_*`; chỉ Docker Compose dùng chúng.

## Redis

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `REDIS_HOST` | Không | `localhost` | Máy chủ Redis (compose prod ghi đè `redis`) |
| `REDIS_PORT` | Không | `6379` | Cổng |
| `REDIS_PASSWORD` | Production, compose | không | Mật khẩu; compose prod bắt buộc |
| `REDIS_QUEUE_DB` | Không | `0` | DB cho hàng đợi BullMQ |
| `REDIS_CACHE_DB` | Không | `1` | DB cho cache danh sách, OTP, quota, rate limit |
| `REDIS_TTL` | Không | `3600000` | TTL mặc định (mili giây) của `CACHE_MANAGER`, lưu trong Redis DB `REDIS_CACHE_DB` qua `@keyv/redis` |

## Xác thực

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `JWT_ACCESS_TOKEN_SECRET` | Boot | không | Ký access token; cũng dùng xác minh token của Socket.IO. Production: tối thiểu 32 ký tự |
| `JWT_ACCESS_EXPIRES_IN` | Boot | không | Thời hạn access token (`.env.example` mẫu `15m`) |
| `JWT_REFRESH_TOKEN_SECRET` | Boot | không | Ký refresh token và tính HMAC lưu phiên. Production: tối thiểu 32 ký tự, phải khác `JWT_ACCESS_TOKEN_SECRET` |
| `JWT_REFRESH_EXPIRES_IN` | Boot | không | Thời hạn refresh token và cookie (mẫu `7d`) |
| `OTP_SECRET` | Boot | không | Khóa HMAC cho OTP. Production: tối thiểu 32 ký tự |
| `GOOGLE_CLIENT_ID` | Production | không | `audience` khi xác minh Google ID token |
| `GOOGLE_CLIENT_SECRET` | Không | không | **Không có chỗ nào trong `src/` đọc biến này** |

Tạo secret bằng `openssl rand -hex 32`. Không đưa vào git.

## Dữ liệu mẫu

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `EMAIL_ADMIN` | Seed | không | Email tài khoản quản trị tạo bởi seed |
| `INIT_PASSWORD` | Seed | không | Mật khẩu của mọi tài khoản do seed tạo. Ngoài `development`/`test` chỉ tạo admin và yêu cầu tối thiểu 12 ký tự |

## Email

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `SMTP_HOST` | Production | không | Máy chủ SMTP |
| `SMTP_EMAIL` | Production | không | Tên đăng nhập SMTP |
| `SMTP_PASSWORD` | Production | không | Mật khẩu SMTP |

Thiếu cấu hình SMTP không làm ứng dụng từ chối khởi động nhưng gửi email sẽ lỗi.

## Nhà cung cấp AI

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `GEMINI_API_KEY` | Có | không | Khóa Gemini; `validateEnv` dừng boot nếu thiếu |
| `GEMINI_MODEL` | Không | `gemini-3.5-flash-lite` | Mô hình Gemini |
| `GROQ_API_KEY` | Không | không | Khóa Groq; thiếu thì Groq không khả dụng |
| `GROQ_CHAT_MODEL` | Không | `openai/gpt-oss-20b` | Mô hình chat |
| `GROQ_SUMMARY_MODEL` | Không | như mô hình chat | Mô hình tóm tắt |
| `GROQ_TIMEOUT_MS` | Không | `30000` | Thời gian chờ của SDK |
| `GROQ_MAX_RETRIES` | Không | `2` | Số lần SDK thử lại |
| `AI_CHAT_PRIMARY_PROVIDER` | Không | `groq` | Nhà cung cấp chính cho chat (`gemini` hoặc `groq`) |
| `AI_CHAT_GEMINI_FALLBACK_ENABLED` | Không | bật | Cho phép dự phòng Gemini khi chat |
| `AI_CHAT_FIRST_TOKEN_TIMEOUT_MS` | Không | `20000` | Thời gian chờ token đầu tiên khi stream chat; quá hạn thì hủy nhà cung cấp chính và dự phòng Gemini |
| `AI_SUMMARY_PRIMARY_PROVIDER` | Không | `groq` | Nhà cung cấp chính cho tóm tắt |
| `AI_SUMMARY_GEMINI_FALLBACK_ENABLED` | Không | bật | Cho phép dự phòng Gemini khi tóm tắt |
| `AI_COST_GROQ_PROMPT_USD_PER_1K` | Không | `0` | Đơn giá token đầu vào để ước tính chi phí (mẫu khác: `AI_COST_PROMPT_USD_PER_1K`) |
| `AI_COST_GROQ_COMPLETION_USD_PER_1K` | Không | `0` | Đơn giá token đầu ra |

## Lưu trữ ảnh (Cloudflare R2)

Cách tạo và giá trị cho từng môi trường: [cloudflare-r2](../07-integrations/cloudflare-r2.md).

| Biến | Bắt buộc | Mặc định | Dùng cho |
|---|---|---|---|
| `R2_ACCOUNT_ID` | Boot | không | Dựng endpoint `https://<id>.r2.cloudflarestorage.com` |
| `R2_ACCESS_KEY_ID` | Boot | không | Khóa truy cập của API token |
| `R2_SECRET_ACCESS_KEY` | Boot | không | Khóa bí mật của API token |
| `R2_UPLOADS_BUCKET` | Boot | không | Bucket private nhận file tải lên |
| `R2_MEDIA_BUCKET` | Boot | không | Bucket public chứa ảnh đã xử lý |
| `MEDIA_BASE_URL` | Boot | không | Origin public của bucket media, không có `/` ở cuối |
| `UPLOAD_INTENT_TTL_SECONDS` | Không | `300` | Thời hạn presigned URL và phiên tải lên |
| `IMAGE_MAX_INPUT_PIXELS` | Không | `17000000` | Số điểm ảnh tối đa của ảnh đầu vào. Gắn với RAM, xem [Cloudflare R2](../07-integrations/cloudflare-r2.md#giới-hạn-ram-khi-xử-lý-ảnh) trước khi tăng |
| `IMAGE_MAX_DIMENSION` | Không | `8000` | Chiều rộng, chiều cao tối đa |
| `IMAGE_PROCESSING_CONCURRENCY` | Không | `1` | Số ảnh xử lý đồng thời. Gắn với RAM, xem mục trên trước khi tăng |

## Ngân sách ngữ cảnh gửi Groq

Bắt buộc ở mọi môi trường: `validateEnv` ([env.validation.ts](../../src/config/env.validation.ts)) dừng boot nếu thiếu hoặc không phải số nguyên dương. Giá trị khuyến nghị nằm trong [ai.constants.ts](../../src/ai/ai.constants.ts).

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `AI_GROQ_HISTORY_LIMIT` | `6` | Số tin lịch sử |
| `AI_GROQ_MAX_INPUT_TOKENS` | `6000` | Trần token đầu vào |
| `AI_GROQ_MAX_MATCHING_JOBS` | `3` | Số tin phù hợp đưa vào prompt |
| `AI_GROQ_MAX_SEARCH_RESULTS` | `3` | Số kết quả tìm kiếm |
| `AI_GROQ_MAX_COMPANY_ITEMS` | `2` | Số công ty |
| `AI_GROQ_MAX_TOP_SKILLS` | `5` | Số kỹ năng hàng đầu |
| `AI_GROQ_MAX_TOP_COMPANIES` | `5` | Số công ty hàng đầu |
| `AI_GROQ_MAX_SUMMARY_CHARS` | `400` | Độ dài tóm tắt |

## Quota Gemini

Mọi biến tùy chọn; mặc định ở [gemini-quota.constants.ts](../../src/gemini/gemini-quota.constants.ts) và [gemini-quota.service.ts](../../src/gemini/gemini-quota.service.ts). Cơ chế: [cv-parsing-and-matching](../03-modules/cv-parsing-and-matching.md#giữ-quota-gemini).

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `GEMINI_RPM` | `15` | Giới hạn mỗi phút |
| `GEMINI_DAILY_BUDGET` | `450` | Ngân sách mỗi ngày |
| `GEMINI_DAILY_ALERT_THRESHOLDS` | `70,85,95` | Ngưỡng cảnh báo (phần trăm) |
| `GEMINI_PARSE_MINUTE_RESERVE`, `GEMINI_PARSE_DAILY_RESERVE` | `0`, `0` | Phần chừa của việc đọc CV |
| `GEMINI_SUMMARY_MINUTE_RESERVE`, `GEMINI_SUMMARY_DAILY_RESERVE` | `4`, `50` | Phần chừa của tóm tắt |
| `GEMINI_CHAT_FALLBACK_MINUTE_RESERVE`, `GEMINI_CHAT_FALLBACK_DAILY_RESERVE` | `2`, `25` | Phần chừa của chat dự phòng |
| `GEMINI_QUOTA_RETRY_JITTER_MS` | `1000` | Nhiễu ngẫu nhiên khi lên lịch lại việc đọc CV |

## Chat

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `CHAT_QUOTA_NORMAL_USER_DAILY_LIMIT` | `30` | Lượt mỗi ngày cho `NORMAL USER` khi không có bản ghi chính sách |
| `CHAT_QUOTA_HR_DAILY_LIMIT` | `100` | Lượt mỗi ngày cho `HR` |
| `CHAT_CONTEXT_CACHE_TTL_MS` | 10 phút | TTL cache ngữ cảnh chat |
| `CHAT_TOOL_ACTION_EXPIRY_MS` | 15 phút | Thời hạn xác nhận hành động |

## Bí mật cần bảo vệ

`JWT_ACCESS_TOKEN_SECRET`, `JWT_REFRESH_TOKEN_SECRET`, `OTP_SECRET`, `MONGO_INITDB_ROOT_PASSWORD`, `REDIS_PASSWORD`, `SMTP_PASSWORD`, `GOOGLE_CLIENT_SECRET`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `INIT_PASSWORD`, `SENTRY_DSN`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. Danh sách trước khi mở production: [production-security-checklist](../08-security/production-security-checklist.md).
