# Marine Aqua — Kiểm tra CLS Hero mobile

- 2026-12-26 10:31 ICT. Project marine-aqua.vn. Astro source edac2eb4d1e4bd4cff5447d562ff72a8782687c4, Knowledge 5a253bb934c4d5a7a5d46e4623e2163a8f85f4c1.
- Read-only browser diagnostic run 51890547092/job/160430731518, 8 independent cold context runs HTTP 200. Mobile normal twice, mobile slow 390/360, font delayed, font blocked, desktop slow all CLS 0. On mobile delayed hero image 1800ms, CLS 0.54092, copy y=87→607 (520px shift), image height=0→520px, parent=346→866px, natural size 389x519. Font already loaded at 1336ms, shift 2763ms as hero image available; not font in this reproduction.
- Source src/styles/marine-aqua-approved.css lines 733–739 mobile img override height:auto; max-height:none; aspect-ratio:auto overrides dimensions reserved by image width/height attributes in src/astro/tablepress/Home_00.astro. Need preserve per-CMS-image intrinsic ratio, verify correct bbox before decode, preserve source responsive picture and full image, no forced crop. No Astro/PHP/CMS changes. Diagnosis only; no production release.

Tìm ra nguyên nhân rồi ông. **Lỗi CLS do ảnh banner mobile tải chậm, không phải do font.**

Mình đo 8 lượt trên production:
- Tải bình thường, mạng chậm, thử trì hoãn font: CLS = **0**.
- Khi cố tình làm ảnh banner chậm 1,8 giây: CLS = **0,541**. Đúng khối `marine-hero-copy` trong ảnh ông gửi bị đẩy xuống **520px**.

CSS đang đặt `aspect-ratio: auto`, làm trình duyệt không giữ sẵn chiều cao ảnh trước khi tải xong. Đó là lý do lỗi lúc có lúc không.

Cách sửa: giữ trước tỷ lệ ảnh theo kích thước thật từ WordPress, không đổi hình, không cắt banner. [Log kiểm thử](https://github.com/ngocnhanvo/marineaqua-actions/actions/runs/51890547092).

Mình mới kiểm tra, chưa thay đổi frontend.

Chế độ code: auto-build
Cổng ghi source: bypass
Trạng thái: DONE — điều tra, chưa triển khai sửa.

## Kiểm chứng WordPress (10:35 ICT)

Read-only native TablePress editor and REST API exact table `home_00` both PASS run 51891092436/job/160432460758. Four saved img HTML values explicitly declare both dimensions: desktop 1536×717, 1440×672, 1440×672; mobile 1086×1448 (Red-Sea_-Ran-San-Ho-Song-Dong.png). Same raw dimensions rendered in Astro. No save or source modification other than read-only Actions QA.

Có đầy đủ ông nhé. Mình đã kiểm tra trực tiếp trong [ESC Table `home_00`](https://admin.marine-aqua.vn/wp-admin/admin.php?page=tablepress&action=edit&table_id=home_00) và đối chiếu REST API WordPress. Cả 4 ảnh đều có khai báo `width` và `height`:

- Desktop 1: 1536 × 717
- Desktop 2: 1440 × 672
- Desktop 3: 1440 × 672
- **Mobile: 1086 × 1448**

Astro cũng đã nhận đúng hai giá trị này. Vậy nên **không cần sửa WordPress**, chỉ cần sửa CSS Astro đang ghi đè tỷ lệ ảnh. [Log xác minh](https://github.com/ngocnhanvo/marineaqua-actions/actions/runs/51891092436).
