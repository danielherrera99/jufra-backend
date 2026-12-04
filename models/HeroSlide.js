const BaseModel = require('./BaseModel');

const mappings = {
    brandKicker: 'brand_kicker',
    statusHighlight: 'status_highlight',
    primaryLabel: 'primary_label',
    primaryAction: 'primary_action',
    secondaryNote: 'secondary_note',
    footerNote: 'footer_note',
    infoTarget: 'info_target',
    modalCategoria: 'modal_categoria',
    modalSubtitulo: 'modal_subtitulo',
    modalTitulo: 'modal_titulo',
    modalDescripcion: 'modal_descripcion',
    modalFecha: 'modal_fecha',
    modalHorario: 'modal_horario',
    modalLugar: 'modal_lugar',
    modalResponsable: 'modal_responsable',
    modalCtaLabel: 'modal_cta_label',
    imageUrl: 'image_url',
    imageAlt: 'image_alt',
    createdAt: 'created_at',
    updatedAt: 'updated_at'
};

module.exports = new BaseModel('hero_slides', mappings);
