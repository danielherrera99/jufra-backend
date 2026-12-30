/**
 * Aplica estilo institucional franciscano a la fila de cabecera de una hoja ExcelJS.
 */
function styleHeaderRow(worksheet, fillArgb = 'FF451A03') {
    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: fillArgb }
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
    headerRow.height = 24;
    worksheet.views = [{ state: 'frozen', ySplit: 1 }];
}

function formatDatePe(raw) {
    if (!raw) return '';
    const s = String(raw);
    const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) {
        return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
    }
    try {
        const d = new Date(raw);
        return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('es-PE', { timeZone: 'America/Lima' });
    } catch {
        return '';
    }
}

module.exports = {
    styleHeaderRow,
    formatDatePe
};
