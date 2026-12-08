import { getVendorCard, listVendorCards, stripVendorFrontmatter } from './vendorCardStore';
import type { VendorCardDefinition } from './types';

export function summarizeVendorCard(definition: VendorCardDefinition): string {
  const sections = definition.structure.map((section) => (
    `${section.title}${section.required ? '（必填）' : ''}：${section.description}`
  )).join('；');
  const qc = definition.qc_checklist.map((item) => item.label).join('、');
  const params = definition.params.map((param) => (
    `${param.key}${param.required ? '*' : ''}(${param.label})`
  )).join(', ');
  const lines = [
    `供应商 ${definition.vendor} / ${definition.modality} / card=${definition.id}`,
    `结构：${sections}`,
    `质检：${qc}`,
    `参数：${params}`,
  ];
  if (definition.markdown?.trim()) {
    lines.push(`校准规范：\n${stripVendorFrontmatter(definition.markdown)}`);
  }
  return lines.join('\n');
}

export function summarizeVendorCardForSkill(modelId: string | undefined): string | undefined {
  if (!modelId?.trim()) return undefined;
  const card = getVendorCard(modelId);
  if (!card) return undefined;
  return summarizeVendorCard(card);
}

export function vendorCardDetails(modelId: string) {
  const card = getVendorCard(modelId);
  return card
    ? { modelId, card, matchedCardId: card.id, summary: summarizeVendorCard(card) }
    : { modelId, knownCards: listVendorCards().map(({ id, vendor, modality }) => ({ id, vendor, modality })) };
}
