# SignalScope Finance package manifest

- Source ZIP: clean source for GitHub and Vercel/Cloudflare deployment.
  Excludes node_modules, dist and the heavy OCR vendor assets. OCR falls
  back to tesseract.js CDN defaults in that deployment.
- Full ZIP: source plus ready-built dist. The dist folder already contains
  the vendored Tesseract OCR engine, English language data, PDF worker and
  spreadsheet/PDF parsing chunks actually used by the app, so the heavy
  runtime assets are present without duplicating public/vendor.
- No node_modules dump and no filler files are included in either package.
- Build from source with: npm install, then npm run build.
