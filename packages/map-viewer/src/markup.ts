/** Escapes text for HTML/SVG markup (element content and quoted attribute values). */
export const escapeMarkup = (value: string) => value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
