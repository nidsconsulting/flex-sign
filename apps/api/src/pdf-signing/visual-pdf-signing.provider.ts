import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  ComposedPdf,
  PdfSigningProvider,
  VisualComposeInput,
} from './pdf-signing.types';

@Injectable()
export class VisualPdfSigningProvider implements PdfSigningProvider {
  async composeVisual(input: VisualComposeInput): Promise<ComposedPdf> {
    let doc: PDFDocument;
    try {
      doc = await PDFDocument.load(input.sourcePdf, { ignoreEncryption: true });
    } catch {
      doc = await PDFDocument.create();
      doc.addPage([612, 792]);
    }

    if (doc.getPageCount() === 0) {
      doc.addPage([612, 792]);
    }

    const font = await doc.embedFont(StandardFonts.Helvetica);

    for (const overlay of input.overlays) {
      const pages = doc.getPages();
      const page = pages[Math.max(0, overlay.page - 1)] ?? pages[0];
      if (!page) continue;
      const { width: pageW, height: pageH } = page.getSize();
      const x = overlay.x * pageW;
      const y = pageH - (overlay.y + overlay.height) * pageH;
      const w = overlay.width * pageW;
      const h = overlay.height * pageH;

      if (overlay.imagePng) {
        try {
          const img = await doc.embedPng(overlay.imagePng);
          page.drawImage(img, { x, y, width: w, height: h });
        } catch {
          page.drawText((overlay.value ?? overlay.type).slice(0, 80), {
            x: x + 2,
            y: y + h / 3,
            size: Math.min(12, h * 0.4),
            font,
            color: rgb(0, 0, 0),
          });
        }
      } else {
        const text = overlay.value ?? overlay.type;
        page.drawRectangle({
          x,
          y,
          width: w,
          height: h,
          borderColor: rgb(0.1, 0.1, 0.1),
          borderWidth: 0.5,
          color: rgb(0.95, 0.95, 0.95),
          opacity: 0.3,
        });
        page.drawText(text.slice(0, 80), {
          x: x + 2,
          y: y + h / 3,
          size: Math.min(12, h * 0.4),
          font,
          color: rgb(0, 0, 0),
        });
      }
    }

    const pdf = Buffer.from(await doc.save());
    const sha256 = createHash('sha256').update(pdf).digest('hex');
    return { pdf, sha256 };
  }
}
