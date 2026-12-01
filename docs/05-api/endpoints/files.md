# API Files

Tiền tố `/api/v1/files`. Controller: [files.controller.ts](../../../src/files/files.controller.ts). Module: [files](../../03-modules/files.md). Lưu trữ: [cloudflare-r2](../../07-integrations/cloudflare-r2.md).

## Danh sách route

| Route | Auth | Mô tả |
|---|---|---|
| `POST /api/v1/files/upload-intents` | Đăng nhập; vai trò theo thư mục | Tạo phiên tải ảnh, trả presigned URL |
| `POST /api/v1/files/upload-intents/:uploadId/complete` | Đăng nhập, đúng người tạo phiên | Kiểm tra, tối ưu và xuất bản ảnh |
| `POST /api/v1/files/upload` | Đăng nhập; vai trò theo thư mục | **Deprecated**: tải multipart, giữ một bản release |
| `DELETE /api/v1/files/remove` | Đăng nhập, vai trò: SUPER ADMIN | Xóa một ảnh |

Giới hạn tốc độ cho ba route tải lên: 10 lần mỗi phút mỗi route (`UPLOAD_THROTTLE`). Mỗi người tối đa 5 phiên đang mở.

## Thư mục

| `folderType` | Loại file | Tối đa | Ai được phép |
|---|---|---|---|
| `avatar` | jpg, jpeg, png, gif, webp | 5 MB | Người dùng đăng nhập |
| `company` | jpg, jpeg, png, gif, webp | 5 MB | Chỉ `HR` và `SUPER ADMIN` |
| `banner` | jpg, jpeg, png, webp | 5 MB | Chỉ `SUPER ADMIN` |

SVG không được nhận. GIF chỉ giữ khung đầu tiên. File CV không đi qua các route này: `POST /resumes/upload-cv` lưu vào thư mục private.

## Tải ảnh bằng upload intent

1. `POST /files/upload-intents`:

   | Field | Kiểu | Bắt buộc | Ghi chú |
   |---|---|---|---|
   | `folderType` | string | Có | `avatar`, `company`, `banner` |
   | `purpose` | string | Không | `logo` (mặc định) hoặc `cover`, chỉ dùng với `company` |
   | `contentType` | string | Có | MIME của file |
   | `size` | number | Có | Đúng số byte sẽ `PUT` |
   | `originalName` | string | Không | Chỉ trả lại trong phản hồi |

   Phản hồi `data`: `{ uploadId, uploadUrl, headers, expiresInSeconds }`.

2. `PUT uploadUrl` với đúng `headers`, không gửi token đăng nhập.
3. `POST /files/upload-intents/:uploadId/complete`. Phản hồi `data`:

   ```json
   {
     "fileName": "<uuid>.webp",
     "originalName": "logo.png",
     "mimeType": "image/webp",
     "size": 4454,
     "folderType": "company",
     "url": "<MEDIA_BASE_URL>/images/company/<uuid>.webp"
   }
   ```

Mỗi phiên chỉ hoàn tất được một lần, kể cả khi lỗi: tạo phiên mới để thử lại.

| Mã | Tình huống |
|---|---|
| 400 | Body sai (`folderType`, MIME, `size` quá 5 MB); chưa `PUT` file |
| 403 | Sai vai trò |
| 404 | Phiên không tồn tại, hết hạn, đã dùng, hoặc của người khác |
| 413 | Route multipart cũ: file quá 5 MB |
| 422 | Sai loại file, nội dung không khớp, ảnh hỏng hoặc quá lớn |
| 429 | Quá giới hạn tốc độ hoặc quá 5 phiên đang mở |
| 503 | Hàng chờ xử lý ảnh đầy |

Kích thước đầu ra: ảnh đại diện tối đa 512×512 (JPEG); logo 512×512, ảnh bìa rộng 1920, banner rộng 2400 (WebP). Ảnh nhỏ không bị phóng to.

## `POST /files/upload` (deprecated)

`multipart/form-data` với field `file`, thư mục chọn bằng header `x-folder-type` (`folder_type` vẫn được đọc). Cùng quy trình xử lý ảnh và cùng dạng phản hồi như trên; `company` luôn dùng kích thước logo.

## Xóa file

`DELETE /files/remove` chỉ `SUPER ADMIN`, nhận `fileName` và `folderType` ([delete-file.dto.ts](../../../src/files/dto/delete-file.dto.ts)) và trả `{ "deleted": true }`. Backend tự dựng key `images/<folderType>/<fileName>`; client không gửi key.
