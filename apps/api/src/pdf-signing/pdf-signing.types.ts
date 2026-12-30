export interface VisualComposeInput {
  sourcePdf: Buffer;
  overlays: Array<{
    page: number;
    x: number;
    y: number;
    width: number;
    height: number;
    type: 'signature' | 'initials' | 'text' | 'name' | 'date' | 'checkbox';
    value?: string;
    imagePng?: Buffer;
  }>;
}

export interface ComposedPdf {
  pdf: Buffer;
  sha256: string;
}

export interface PadesSealInput {
  pdf: Buffer;
}

export interface SealedPdf {
  pdf: Buffer;
  sha256: string;
}

export interface VerifyInput {
  pdf: Buffer;
}

export interface VerifyResult {
  valid: boolean;
  details?: Record<string, unknown>;
}

export interface PdfSigningProvider {
  composeVisual(input: VisualComposeInput): Promise<ComposedPdf>;
  sealPades?(input: PadesSealInput): Promise<SealedPdf>;
  verify?(input: VerifyInput): Promise<VerifyResult>;
}

export const PDF_SIGNING_PROVIDER = Symbol('PDF_SIGNING_PROVIDER');
