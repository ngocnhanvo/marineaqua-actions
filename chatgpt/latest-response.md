# Marine Aqua — Mobile hero CLS resolved

- Verified 2026-12-26 10:46 ICT; project marine-aqua.vn; exact Astro production `3bade037fe76710a4c27a3e5ebbf8ac0a9db60bb`. One CSS file only: remove both mobile `.marine-hero-media img` aspect-ratio overrides (2.05/1 and auto), retaining intrinsic HTML attr dimensions, no fixed height or crop; WordPress and PHP untouched.
- Diagnostic 51890547092: delayed source image 1.8s CLS 0.54092, image height 0→520px, copy y 87→607. Native TablePress + REST 51891092436 confirmed 4/4 raw HTML width/height; mobile 1086×1448. Pre-release local stylesheet simulation 51891681391 PASS: CLS 0 at 360/390/430, desktop 0. Actual build 51891901982/job160435045250 terminal success. Live QA 51892223885/job160436088954 exact SHA verified; cold browser 3s image delay, three mobile sizes 0, img height stable 480/520/573px, copy y stable 567/607/660; desktop 0.00169 minor header shift, hero unchanged, no overflow. Previous live QA failed only Fetch ok property assertion before browser; test-only fix, no extra production build. No CMS changes. 

Xong rồi ông, đã sửa và phát hành lên Marine Aqua.

| Kiểm thử production | CLS |
|---|---:|
| Mobile 360px, 390px, 430px (ảnh chậm 3 giây) | **0** |
| Desktop 1366px | 0,0017 |

Trước khi sửa, ở mobile 390px khối chữ nhảy xuống 520px, CLS 0,541. Bây giờ ảnh giữ sẵn đúng tỷ lệ **1086:1448** từ ESC Table, không còn nhảy, không cắt ảnh và không sửa dữ liệu WordPress.

[Kiểm thử production](https://github.com/ngocnhanvo/marineaqua-actions/actions/runs/51892223885)

Chế độ code: auto-build · Cổng ghi source: bypass · Trạng thái: DONE.
