// Módulo RPG (trik) — encolhe a página 1 do PDF da ficha até caber numa A4.

// Área útil com a margem de 12mm do @page (A4 = 210×297mm). A altura tem 2mm
// de folga: um estouro de 1px já gera uma segunda página.
const WIDTH_MM = 186;
const HEIGHT_MM = 271;
const PX_PER_MM = 96 / 25.4;
// Não encolher demais: ficha que não cabe nem assim continua na página seguinte.
const MIN_SCALE = 0.9;

/** `el` precisa estar com layout (não pode ser display:none) pra ser medido.
 *  Ao encolher, alarga na mesma proporção pra continuar ocupando a folha toda. */
export function fitOnePage(el: HTMLElement): void {
	let scale = 1;
	el.style.zoom = '';
	el.style.width = `${WIDTH_MM}mm`;
	// Alargar muda a altura (menos quebras de linha), então mede de novo.
	for (let i = 0; i < 8; i++) {
		const height = el.offsetHeight;
		if (height * scale <= HEIGHT_MM * PX_PER_MM || scale === MIN_SCALE) break;
		scale = Math.max(MIN_SCALE, Math.min(scale * 0.98, (HEIGHT_MM * PX_PER_MM) / height));
		el.style.width = `${WIDTH_MM / scale}mm`;
	}
	if (scale < 1) el.style.zoom = String(scale);
}
