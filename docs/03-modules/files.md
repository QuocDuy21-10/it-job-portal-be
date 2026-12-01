# Module Files

## Overview

Nhận ảnh tải lên (ảnh đại diện, logo và ảnh bìa công ty, banner), kiểm tra, tối ưu bằng sharp, lưu trên Cloudflare R2 và xóa khi cần. File CV không thuộc module này ([resumes](resumes.md)).

## Responsibilities

- Kiểm tra vai trò, loại file và dung lượng theo thư mục.
- Cấp presigned URL, kiểm tra nội dung thật, resize, xóa metadata, xuất bản ảnh.
- Kiểm tra ảnh tồn tại và thuộc về người dùng khi module khác gắn ảnh.
- Xóa ảnh, dọn ảnh mồ côi theo yêu cầu của module khác.

## Architecture

| Thành phần | File | Vai trò |
|---|---|---|
| Controller | [files.controller.ts](../../src/files/files.controller.ts) | Bốn route `/api/v1/files` |
| Service | [files.service.ts](../../src/files/files.service.ts) | Điều phối tải lên, xóa, dọn dẹp, kiểm tra chủ sở hữu |
| Xử lý ảnh | [image-processing.service.ts](../../src/files/image-processing.service.ts) | Kiểm tra và mã hóa lại bằng sharp |
| Phiên tải lên | [upload-intent.service.ts](../../src/files/upload-intent.service.ts) | Lưu phiên trong Redis |
| Lưu trữ | [storage.interface.ts](../../src/files/storage/storage.interface.ts), [r2-storage.provider.ts](../../src/files/storage/r2-storage.provider.ts) | Interface `StorageService` và bản R2 (S3 API) |
| Chính sách | [upload-policy.ts](../../src/files/constants/upload-policy.ts), [image-presets.ts](../../src/files/constants/image-presets.ts) | MIME, dung lượng, vai trò, kích thước đầu ra |
| Guard | [upload-auth.guard.ts](../../src/files/guards/upload-auth.guard.ts) | Kiểm tra vai trò theo thư mục (body hoặc header) |
| Multer | [multer.config.ts](../../src/files/multer.config.ts) | Chỉ cho route multipart cũ, giữ file trong bộ nhớ |

Đổi nhà cung cấp lưu trữ: viết một lớp khác thực thi `StorageService` và đổi provider `STORAGE_SERVICE` trong [files.module.ts](../../src/files/files.module.ts).

## Dependencies

Dùng `REDIS_CLIENT` toàn cục. Không import module nghiệp vụ. `companies`, `site-content` và `cv-profiles` import `files`.

## Business Rules

- Bảng thư mục, loại file, vai trò: [API files](../05-api/endpoints/files.md#thư-mục).
- Client không bao giờ gửi object key.
- Gắn logo, ảnh bìa: file phải tồn tại và (trừ `SUPER ADMIN`) do chính người đó tải lên. Chuyển file giữa logo và ảnh bìa của cùng công ty không bị kiểm tra lại.
- Ảnh cũ được xóa sau khi database đã cập nhật; xóa lỗi chỉ ghi log, cron dọn lại.
- Cron dọn ảnh mồ côi chỉ xóa file cũ hơn 24 giờ và dừng khi database không trả về tham chiếu nào.

## Data Model

Không có collection. Tên file hoặc URL được lưu ở field của collection khác (`users.avatar`, `companies.logo`, `companies.coverImage`, `banners.fileName`, `cvprofiles.personalInfo.avatar`).

## Error Handling

Xem [bảng mã lỗi](../05-api/endpoints/files.md#tải-ảnh-bằng-upload-intent).

## Known Limitation

- Giới hạn 5 phiên đang mở được đếm rồi mới ghi, nên các request song song có thể vượt nhẹ.
- Ảnh banner tải lên nhưng không dùng chưa có cron dọn.
- Bucket R2 không nằm trong bản sao lưu hằng ngày ([cloudflare-r2](../07-integrations/cloudflare-r2.md#sao-lưu)).

## Testing

Unit test trong `src/files/` (sharp chạy thật), e2e dùng [in-memory-storage.ts](../../test/utils/in-memory-storage.ts). Kiểm tra với R2 thật: `npm run smoke:r2`.

## Source References

[src/files/](../../src/files/). File cũ trên đĩa vẫn được phục vụ bởi `useStaticAssets` ở [app.setup.ts](../../src/app.setup.ts) trong giai đoạn chuyển đổi.
