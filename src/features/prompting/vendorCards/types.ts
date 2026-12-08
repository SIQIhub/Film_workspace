export type VendorCardModality = 'image' | 'video' | 'audio' | 'multimodal';

export interface VendorCardStructureSection {
  id: string;
  title: string;
  description: string;
  required?: boolean;
}

export interface VendorCardQcItem {
  id: string;
  label: string;
  hint?: string;
}

export interface VendorCardParamHint {
  key: string;
  label: string;
  description?: string;
  required?: boolean;
}

export interface VendorCardDefinition {
  id: string;
  vendor: string;
  modality: VendorCardModality;
  title?: string;
  provider?: string;
  backend?: string;
  status?: string;
  markdown?: string;
  aliases?: string[];
  structure: VendorCardStructureSection[];
  qc_checklist: VendorCardQcItem[];
  params: VendorCardParamHint[];
}
