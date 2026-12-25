/**
 * Shared direct PDF exporter for standalone TomTom GIS sample reports.
 * Captures the entire report container (text, SVG GIS maps, charts, and tables)
 * into a crisp multi-page A4 PDF and triggers direct download.
 */
(function attachDirectPdfExport() {
  const btn = document.getElementById('exportPdfBtn');
  if (!btn) return;

  btn.textContent = '下載完整 PDF';

  // Replace any earlier click listener by cloning the button
  const freshBtn = btn.cloneNode(true);
  btn.parentNode.replaceChild(freshBtn, btn);

  freshBtn.addEventListener('click', async () => {
    if (typeof window.html2canvas === 'undefined' || !window.jspdf?.jsPDF) {
      window.print();
      return;
    }

    const container = document.querySelector('body > div');
    if (!container) return;

    const origText = freshBtn.textContent;
    freshBtn.disabled = true;
    freshBtn.textContent = '正在生成 PDF...';

    const noPrintEls = Array.from(document.querySelectorAll('.no-print'));
    const prevDisplays = noPrintEls.map((el) => el.style.display);
    noPrintEls.forEach((el) => {
      el.style.display = 'none';
    });

    try {
      await new Promise((r) => setTimeout(r, 120));

      const canvas = await window.html2canvas(container, {
        scale: 2,
        useCORS: true,
        allowTaint: false,
        backgroundColor: '#f9f8f6',
        logging: false,
        windowWidth: Math.max(container.scrollWidth, 1120),
      });

      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4',
        compress: true,
      });

      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const margin = 10;
      const contentW = pageW - margin * 2;
      const contentH = pageH - margin * 2;

      const imgW = canvas.width;
      const imgH = canvas.height;
      const pxPerMm = imgW / contentW;
      const sliceHeightPx = Math.floor(contentH * pxPerMm);

      let offsetY = 0;
      let pageIndex = 0;

      while (offsetY < imgH) {
        const currentSliceH = Math.min(sliceHeightPx, imgH - offsetY);
        const pageCanvas = document.createElement('canvas');
        pageCanvas.width = imgW;
        pageCanvas.height = currentSliceH;

        const ctx = pageCanvas.getContext('2d');
        ctx.fillStyle = '#f9f8f6';
        ctx.fillRect(0, 0, imgW, currentSliceH);
        ctx.drawImage(canvas, 0, offsetY, imgW, currentSliceH, 0, 0, imgW, currentSliceH);

        const imgData = pageCanvas.toDataURL('image/jpeg', 0.94);
        const renderedH = currentSliceH / pxPerMm;

        if (pageIndex > 0) pdf.addPage();
        pdf.addImage(imgData, 'JPEG', margin, margin, contentW, renderedH, undefined, 'FAST');

        offsetY += currentSliceH;
        pageIndex++;
      }

      const fileName = (document.title || 'tomtom-gis-report')
        .replace(/[\\/:*?"<>|]/g, '_')
        .slice(0, 60);
      pdf.save(`${fileName}.pdf`);
    } catch (err) {
      console.error('[PDF Export] Error:', err);
      window.print();
    } finally {
      noPrintEls.forEach((el, i) => {
        el.style.display = prevDisplays[i];
      });
      freshBtn.disabled = false;
      freshBtn.textContent = origText;
    }
  });
})();
