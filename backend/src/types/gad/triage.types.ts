export type GadPageEncodingKind =
  | 'VARIPDM_VECTOR_STROKES'
  | 'AUTOCAD_SHX'
  | 'ADOBE_ANNOTATED_TEXT'
  | 'PURE_SCAN_NO_TEXT'
  | 'MIXED_OR_VECTOR_TEXT'
  | 'UNKNOWN';

export type GadTriagePageClass =
  | 'CAD_DRAWING'
  | 'ADMIN_NON_DRAWING'
  | 'FINISHES_OR_SUPPLEMENTAL';

export interface GadPageTriageState {
  pageNumber: number;
  pageClass: GadTriagePageClass;
  autoSkipped: boolean;
  effectiveSkipped: boolean;
  manualOverride: 'INCLUDE' | 'SKIP' | null;
  detectedRotationFixDeg: 0 | 90 | 180 | 270;
  effectiveRotationDeg: 0 | 90 | 180 | 270;
  skewDeg: number;
  confidence: number;
  reasons: string[];
  normThumbFilename: string;
}

export interface GadTriageSummary {
  totalPages: number;
  activeDrawingPages: number;
  skippedAdminPages: number;
  rotatedPagesAdjusted: number;
  completedAt: string;
}

export interface GadPageInventoryItem {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  pdfRotationDeg: number;
  textCharCount: number;
  vectorPathCount: number;
  imageCount: number;
  annotCount: number;
  hasShxAnnotations: boolean;
  hasAdobeMarkups: boolean;
  encodingKind: GadPageEncodingKind;
  thumbFilename: string;
}
