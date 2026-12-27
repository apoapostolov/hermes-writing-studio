import defaults from '../../zone-templates.json';

export interface ZoneTemplateEntry {
  id: string;
  label: string;
  instruction: string;
  maxTokens?: number;
}

export interface ZoneTemplates {
  sizes: ZoneTemplateEntry[];
  styles: ZoneTemplateEntry[];
  warnings?: string[];
}

export const DEFAULT_ZONE_TEMPLATES: ZoneTemplates = {
  sizes: (defaults as ZoneTemplates).sizes,
  styles: (defaults as ZoneTemplates).styles,
};
