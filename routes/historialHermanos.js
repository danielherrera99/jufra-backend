const express = require('express');
const router = express.Router();
const db = require('../db');
const HistorialHermano = require('../models/HistorialHermano');
const { proteger, autorizarRoles } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/security');
const { registrarAuditoria } = require('../utils/auditoria');

const dniLookupLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 12,
    keyPrefix: 'padron-dni-lookup',
    message: 'Demasiadas consultas de DNI seguidas. Espera unos minutos e intenta de nuevo.'
});
const {
    isSuperAdmin,
    getUserFraternidadId,
    resolveTargetFraternidadId,
    isAllFilter
} = require('../utils/multiTenantFilter');
const {
    ETAPAS_VALIDAS,
    calcularEdad,
    cleanDni,
    sanitizeDateField,
    syncHistorialToUsuario
} = require('../utils/syncHermanoUsuario');

const ESTADOS_VALIDOS = ['activo', 'intermitente', 'retirado', 'traslado', 'ofs'];

const ESTADO_SORT_ORDER = {
    activo: 0,
    intermitente: 1,
    ofs: 2,
    traslado: 3,
    retirado: 4
};

function compareHistorialHermanos(a, b) {
    const orderA = Object.prototype.hasOwnProperty.call(ESTADO_SORT_ORDER, a?.estadoActual)
        ? ESTADO_SORT_ORDER[a.estadoActual]
        : 99;
    const orderB = Object.prototype.hasOwnProperty.call(ESTADO_SORT_ORDER, b?.estadoActual)
        ? ESTADO_SORT_ORDER[b.estadoActual]
        : 99;
    if (orderA !== orderB) return orderA - orderB;

    const nameA = [a?.nombres, a?.apellidoPaterno, a?.apellidoMaterno].filter(Boolean).join(' ').trim();
    const nameB = [b?.nombres, b?.apellidoPaterno, b?.apellidoMaterno].filter(Boolean).join(' ').trim();
    return nameA.localeCompare(nameB, 'es', { sensitivity: 'base', numeric: true });
}

const DATE_FIELDS = [
    'fechaNacimiento',
    'fechaIngreso',
    'fechaIniciacion',
    'fechaAceptacion',
    'fechaComprometido',
    'fechaRenovacion'
];

const ALL_EDITABLE_FIELDS = [
    'dni',
    'nombres',
    'apellidoPaterno',
    'apellidoMaterno',
    'sexo',
    'fechaNacimiento',
    'email',
    'telefono',
    'direccion',
    'distrito',
    'parroquia',
    'ocupacion',
    'tallaPolo',
    'alergias',
    'tipoSangre',
    'condicionesMedicas',
    'nombreContactoEmergencia',
    'contactoEmergencia',
    'parentescoContactoEmergencia',
    'fraternidadId',
    'anioNifra',
    'anioAdofra',
    'fechaIngreso',
    'fechaIniciacion',
    'fechaAceptacion',
    'fechaComprometido',
    'fechaRenovacion',
    'etapaActual',
    'sacramentos',
    'ministeriosTalentos',
    'estadoActual',
    'fraternidadAnterior',
    'fechaEgresoMotivo',
    'observaciones',
    'origenRegistro'
];

function normalizeText(str) {
    return typeof str === 'string'
        ? str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        : '';
}

function buildSanitizedPayload(body) {
    const payload = {};
    for (const field of ALL_EDITABLE_FIELDS) {
        if (body[field] === undefined) continue;
        if (field === 'dni') {
            payload.dni = cleanDni(body.dni);
            continue;
        }
        if (DATE_FIELDS.includes(field)) {
            payload[field] = sanitizeDateField(body[field]);
            continue;
        }
        if (field === 'etapaActual') {
            const val = String(body.etapaActual || '').trim();
            payload.etapaActual = ETAPAS_VALIDAS.includes(val) ? val : 'aspirante';
            continue;
        }
        if (field === 'estadoActual') {
            const val = String(body.estadoActual || '').trim();
            payload.estadoActual = ESTADOS_VALIDOS.includes(val) ? val : 'activo';
            continue;
        }
        payload[field] = typeof body[field] === 'string' ? body[field].trim() : body[field];
    }
    return payload;
}

function formatEnrichedRow(row) {
    const item = HistorialHermano.fromPostgres(row);
    item.edad = calcularEdad(row.fecha_nacimiento);
    item.tieneCuenta = Boolean(row.usuario_id);
    item.usuarioId = row.usuario_id || null;
    item.usuarioActivo = row.usuario_id ? Boolean(row.usuario_activo) : null;
    item.username = row.usuario_username || null;
    item.fraternidadNombre = row.fraternidad_nombre || '';
    return item;
}

async function queryHistorialList(req) {
    let knexQuery = db('historial_hermanos as h')
        .leftJoin('usuarios as u', 'u.persona_id', 'h.id')
        .leftJoin('fraternidades as f', 'f.id', 'h.fraternidad_id')
        .select(
            'h.*',
            'u.id as usuario_id',
            'u.activo as usuario_activo',
            'u.username as usuario_username',
            'f.nombre as fraternidad_nombre'
        )
        .orderBy('h.apellido_paterno', 'asc')
        .orderBy('h.nombres', 'asc');

    if (isSuperAdmin(req.usuario)) {
        const qFrat = req.query?.fraternidadId || req.query?.fraternidad_id;
        if (!isAllFilter(qFrat)) {
            knexQuery = knexQuery.where('h.fraternidad_id', qFrat);
        }
    } else {
        const userFratId = getUserFraternidadId(req.usuario);
        if (userFratId) {
            knexQuery = knexQuery.where('h.fraternidad_id', userFratId);
        }
    }

    const { estadoActual, etapaActual, tieneCuenta, search } = req.query || {};
    if (estadoActual && estadoActual !== 'todos' && estadoActual !== 'todas') {
        knexQuery = knexQuery.where('h.estado_actual', estadoActual);
    }
    if (etapaActual && etapaActual !== 'todas' && etapaActual !== 'todos') {
        knexQuery = knexQuery.where('h.etapa_actual', etapaActual);
    }
    if (tieneCuenta === 'si' || tieneCuenta === 'con_cuenta') {
        knexQuery = knexQuery.whereNotNull('u.id');
    } else if (tieneCuenta === 'no' || tieneCuenta === 'sin_cuenta') {
        knexQuery = knexQuery.whereNull('u.id');
    } else if (tieneCuenta === 'pendiente') {
        knexQuery = knexQuery.whereNotNull('u.id').where('u.activo', false);
    }

    const rows = await knexQuery;
    let items = rows.map(formatEnrichedRow);

    if (search && String(search).trim()) {
        const term = normalizeText(String(search)).trim();
        items = items.filter((item) => {
            const haystack = normalizeText(
                `${item.dni || ''} ${item.nombres || ''} ${item.apellidoPaterno || ''} ${item.apellidoMaterno || ''} ${item.email || ''} ${item.telefono || ''} ${item.parroquia || ''} ${item.username || ''}`
            );
            return haystack.includes(term);
        });
    }

    items.sort(compareHistorialHermanos);
    return items;
}

// @route   GET /api/historial-hermanos/resumen
// @desc    Resumen de conteos del padrón activo e intermitente y distribución por etapas
// @access  Private (Cualquier hermano autenticado de la fraternidad)
router.get('/resumen', proteger, async (req, res) => {
    try {
        let knexQuery = db('historial_hermanos')
            .whereIn('estado_actual', ['activo', 'intermitente'])
            .select('estado_actual', 'etapa_actual', 'fecha_iniciacion', 'fecha_aceptacion', 'fecha_comprometido');

        if (isSuperAdmin(req.usuario)) {
            const qFrat = req.query?.fraternidadId || req.query?.fraternidad_id;
            if (!isAllFilter(qFrat)) {
                knexQuery = knexQuery.where('fraternidad_id', qFrat);
            }
        } else {
            const userFratId = getUserFraternidadId(req.usuario);
            if (userFratId) {
                knexQuery = knexQuery.where('fraternidad_id', userFratId);
            }
        }

        const rows = await knexQuery;
        const porEtapa = {
            aspirante: 0,
            iniciado: 0,
            en_formacion: 0,
            promesado: 0
        };
        let activos = 0;
        let intermitentes = 0;

        for (const r of rows) {
            if (r.estado_actual === 'intermitente') intermitentes += 1;
            else activos += 1;

            const raw = String(r.etapa_actual || '').toLowerCase().trim();
            let etapa = 'aspirante';
            if (raw === 'promesado' || raw.includes('prome')) {
                etapa = 'promesado';
            } else if (raw === 'en_formacion' || raw.includes('formaci')) {
                etapa = 'en_formacion';
            } else if (raw === 'iniciado' || raw.includes('inici')) {
                etapa = 'iniciado';
            } else if (r.fecha_comprometido) {
                etapa = 'promesado';
            } else if (r.fecha_aceptacion) {
                etapa = 'en_formacion';
            } else if (r.fecha_iniciacion) {
                etapa = 'iniciado';
            }

            porEtapa[etapa] += 1;
        }

        res.status(200).json({
            success: true,
            total: rows.length,
            activos,
            intermitentes,
            porEtapa
        });
    } catch (error) {
        console.error('Error obteniendo resumen de historial_hermanos:', error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener resumen del padrón'
        });
    }
});

// @route   GET /api/historial-hermanos/buscar-dni/:dni
// @desc    Buscar ficha en padrón maestro por DNI para autocompletado de registro
// @access  Public
router.get('/buscar-dni/:dni', dniLookupLimiter, async (req, res) => {
    try {
        const dni = cleanDni(req.params.dni);
        if (!dni || dni.length < 6) {
            return res.status(200).json({
                success: true,
                encontrado: false,
                tieneCuenta: false,
                datos: null
            });
        }

        const row = await db('historial_hermanos').where('dni', dni).first();
        if (!row) {
            return res.status(200).json({
                success: true,
                encontrado: false,
                tieneCuenta: false,
                datos: null
            });
        }

        const linkedUser = await db('usuarios')
            .where('persona_id', row.id)
            .select('id', 'activo', 'username')
            .first();

        res.status(200).json({
            success: true,
            encontrado: true,
            tieneCuenta: Boolean(linkedUser),
            usuarioActivo: linkedUser ? Boolean(linkedUser.activo) : false,
            datos: {
                id: row.id,
                dni: row.dni,
                nombres: row.nombres,
                apellidoPaterno: row.apellido_paterno,
                apellidoMaterno: row.apellido_materno || '',
                email: row.email || '',
                telefono: row.telefono || '',
                fechaNacimiento: row.fecha_nacimiento ? (sanitizeDateField(row.fecha_nacimiento) || '') : '',
                fraternidadId: row.fraternidad_id || ''
            }
        });
    } catch (error) {
        console.error('Error buscando DNI en historial_hermanos:', error);
        res.status(500).json({
            success: false,
            message: 'Error al consultar DNI'
        });
    }
});

// @route   GET /api/historial-hermanos/exportar
// @desc    Exportar padrón maestro filtrado a Excel (.xlsx)
// @access  Private (Admin/Consejo)
router.get('/exportar', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const items = await queryHistorialList(req);
        const ExcelJS = require('exceljs');
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Historial de Hermanos');

        const ETAPA_LABELS = {
            aspirante: 'Aspirante',
            iniciado: 'Iniciado',
            en_formacion: 'En Formación',
            promesado: 'Promesado'
        };
        const ESTADO_LABELS = {
            activo: 'Activo',
            intermitente: 'Intermitente',
            retirado: 'Retirado',
            traslado: 'Traslado',
            ofs: 'Pasó a OFS'
        };

        worksheet.columns = [
            { header: 'DNI', key: 'dni', width: 13 },
            { header: 'Nombres', key: 'nombres', width: 22 },
            { header: 'Apellido Paterno', key: 'apellidoPaterno', width: 18 },
            { header: 'Apellido Materno', key: 'apellidoMaterno', width: 18 },
            { header: 'Edad', key: 'edad', width: 8 },
            { header: 'Sexo', key: 'sexo', width: 12 },
            { header: 'Fecha Nacimiento', key: 'fechaNacimiento', width: 16 },
            { header: 'Correo', key: 'email', width: 26 },
            { header: 'Teléfono', key: 'telefono', width: 15 },
            { header: 'Dirección', key: 'direccion', width: 28 },
            { header: 'Distrito', key: 'distrito', width: 16 },
            { header: 'Parroquia', key: 'parroquia', width: 26 },
            { header: 'Ocupación', key: 'ocupacion', width: 22 },
            { header: 'Talla Polo', key: 'tallaPolo', width: 11 },
            { header: 'Fraternidad', key: 'fraternidadNombre', width: 24 },
            { header: 'Etapa Actual', key: 'etapaLabel', width: 15 },
            { header: 'Estado Actual', key: 'estadoLabel', width: 15 },
            { header: 'Cuenta en Sistema', key: 'cuentaEstado', width: 18 },
            { header: 'Usuario', key: 'username', width: 16 },
            { header: 'Alergias', key: 'alergias', width: 22 },
            { header: 'Tipo Sangre', key: 'tipoSangre', width: 12 },
            { header: 'Condiciones Médicas', key: 'condicionesMedicas', width: 24 },
            { header: 'Contacto Emergencia', key: 'nombreContactoEmergencia', width: 24 },
            { header: 'Tel. Emergencia', key: 'contactoEmergencia', width: 16 },
            { header: 'Parentesco', key: 'parentescoContactoEmergencia', width: 14 },
            { header: 'Año NIFRA', key: 'anioNifra', width: 12 },
            { header: 'Año ADOFRA', key: 'anioAdofra', width: 12 },
            { header: 'F. Ingreso', key: 'fechaIngreso', width: 14 },
            { header: 'F. Iniciación', key: 'fechaIniciacion', width: 14 },
            { header: 'F. Aceptación', key: 'fechaAceptacion', width: 14 },
            { header: 'F. Comprometido', key: 'fechaComprometido', width: 15 },
            { header: 'F. Renovación', key: 'fechaRenovacion', width: 14 },
            { header: 'Sacramentos', key: 'sacramentos', width: 24 },
            { header: 'Ministerios / Talentos', key: 'ministeriosTalentos', width: 24 },
            { header: 'Fraternidad Anterior', key: 'fraternidadAnterior', width: 22 },
            { header: 'Motivo Egreso', key: 'fechaEgresoMotivo', width: 22 },
            { header: 'Observaciones', key: 'observaciones', width: 30 }
        ];

        const headerRow = worksheet.getRow(1);
        headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        headerRow.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF451A03' }
        };
        headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
        headerRow.height = 24;

        const fmtDate = (val) => sanitizeDateField(val) || '';

        items.forEach((h) => {
            const cuentaEstado = !h.tieneCuenta
                ? 'Sin cuenta'
                : h.usuarioActivo
                    ? 'Cuenta activa'
                    : 'Pendiente aprob.';

            worksheet.addRow({
                dni: h.dni || '',
                nombres: h.nombres || '',
                apellidoPaterno: h.apellidoPaterno || '',
                apellidoMaterno: h.apellidoMaterno || '',
                edad: h.edad !== null && h.edad !== undefined ? h.edad : '',
                sexo: h.sexo || '',
                fechaNacimiento: fmtDate(h.fechaNacimiento),
                email: h.email || '',
                telefono: h.telefono || '',
                direccion: h.direccion || '',
                distrito: h.distrito || '',
                parroquia: h.parroquia || '',
                ocupacion: h.ocupacion || '',
                tallaPolo: h.tallaPolo || '',
                fraternidadNombre: h.fraternidadNombre || '',
                etapaLabel: ETAPA_LABELS[h.etapaActual] || h.etapaActual || '',
                estadoLabel: ESTADO_LABELS[h.estadoActual] || h.estadoActual || '',
                cuentaEstado,
                username: h.username || '',
                alergias: h.alergias || '',
                tipoSangre: h.tipoSangre || '',
                condicionesMedicas: h.condicionesMedicas || '',
                nombreContactoEmergencia: h.nombreContactoEmergencia || '',
                contactoEmergencia: h.contactoEmergencia || '',
                parentescoContactoEmergencia: h.parentescoContactoEmergencia || '',
                anioNifra: h.anioNifra || '',
                anioAdofra: h.anioAdofra || '',
                fechaIngreso: fmtDate(h.fechaIngreso),
                fechaIniciacion: fmtDate(h.fechaIniciacion),
                fechaAceptacion: fmtDate(h.fechaAceptacion),
                fechaComprometido: fmtDate(h.fechaComprometido),
                fechaRenovacion: fmtDate(h.fechaRenovacion),
                sacramentos: h.sacramentos || '',
                ministeriosTalentos: h.ministeriosTalentos || '',
                fraternidadAnterior: h.fraternidadAnterior || '',
                fechaEgresoMotivo: h.fechaEgresoMotivo || '',
                observaciones: h.observaciones || ''
            });
        });

        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
            'Content-Disposition',
            'attachment; filename=historial_hermanos_jufra.xlsx'
        );

        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        console.error('Error exportando historial_hermanos a Excel:', error);
        res.status(500).json({
            success: false,
            message: 'Error al exportar padrón a Excel',
            error: error.message
        });
    }
});

// @route   GET /api/historial-hermanos
// @desc    Listar padrón maestro filtrado por fraternidad y parámetros
// @access  Private (Admin/Consejo)
router.get('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const items = await queryHistorialList(req);
        res.status(200).json({
            success: true,
            count: items.length,
            historial: items
        });
    } catch (error) {
        console.error('Error listando historial_hermanos:', error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener historial de hermanos'
        });
    }
});

// @route   POST /api/historial-hermanos
// @desc    Crear una nueva ficha maestra en historial_hermanos
// @access  Private (Admin/Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const sanitized = buildSanitizedPayload(req.body);

        if (!sanitized.dni || !sanitized.nombres || !sanitized.apellidoPaterno) {
            return res.status(400).json({
                success: false,
                message: 'DNI, nombres y apellido paterno son obligatorios.'
            });
        }

        const existingDni = await db('historial_hermanos').where('dni', sanitized.dni).first();
        if (existingDni) {
            return res.status(400).json({
                success: false,
                message: `Ya existe una ficha registrada con el DNI ${sanitized.dni}.`
            });
        }

        let fraternidadId = resolveTargetFraternidadId(req);
        if (!fraternidadId || isAllFilter(fraternidadId)) {
            const pomalca = await db('fraternidades')
                .whereRaw('UPPER(nombre) LIKE ?', ['%POMALCA%'])
                .first();
            fraternidadId = pomalca ? pomalca.id : null;
        }
        sanitized.fraternidadId = fraternidadId;
        sanitized.origenRegistro = sanitized.origenRegistro || 'consejo';
        sanitized.etapaActual = sanitized.etapaActual || 'aspirante';
        sanitized.estadoActual = sanitized.estadoActual || 'activo';

        const created = await HistorialHermano.create(sanitized);
        const row = await db('historial_hermanos as h')
            .leftJoin('usuarios as u', 'u.persona_id', 'h.id')
            .leftJoin('fraternidades as f', 'f.id', 'h.fraternidad_id')
            .where('h.id', created.id)
            .select(
                'h.*',
                'u.id as usuario_id',
                'u.activo as usuario_activo',
                'u.username as usuario_username',
                'f.nombre as fraternidad_nombre'
            )
            .first();

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'REGISTRO EN PADRÓN',
            area: 'padron',
            modulo: 'Padrón',
            descripcion: `Registró ficha fraterna en Padrón Maestro`,
            detalles: {
                dni: sanitized.dni,
                nombres: `${sanitized.nombres} ${sanitized.apellidoPaterno || ''}`.trim(),
                etapa: sanitized.etapaActual,
                estado: sanitized.estadoActual
            },
            fraternidadId
        });

        res.status(201).json({
            success: true,
            message: 'Ficha registrada correctamente en el padrón maestro.',
            item: formatEnrichedRow(row)
        });
    } catch (error) {
        console.error('Error creando ficha en historial_hermanos:', error);
        res.status(500).json({
            success: false,
            message: 'Error al registrar ficha',
            error: error.message
        });
    }
});

// @route   PUT /api/historial-hermanos/:id
// @desc    Actualizar ficha maestra y sincronizar con cuenta vinculada
// @access  Private (Admin/Consejo)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const existing = await db('historial_hermanos').where('id', req.params.id).first();
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Ficha no encontrada' });
        }

        if (!isSuperAdmin(req.usuario)) {
            const userFrat = getUserFraternidadId(req.usuario);
            if (userFrat && existing.fraternidad_id && String(existing.fraternidad_id) !== String(userFrat)) {
                return res.status(403).json({ success: false, message: 'No autorizado para editar fichas de otra fraternidad.' });
            }
        }

        const sanitized = buildSanitizedPayload(req.body);
        if (!isSuperAdmin(req.usuario)) {
            delete sanitized.fraternidadId;
        } else if (sanitized.fraternidadId !== undefined && isAllFilter(sanitized.fraternidadId)) {
            delete sanitized.fraternidadId;
        }

        if (sanitized.dni && sanitized.dni !== existing.dni) {
            const dniCollision = await db('historial_hermanos')
                .where('dni', sanitized.dni)
                .whereNot('id', req.params.id)
                .first();
            if (dniCollision) {
                return res.status(400).json({
                    success: false,
                    message: `Otro hermano ya tiene registrado el DNI ${sanitized.dni}.`
                });
            }
        }

        sanitized.updatedAt = new Date();
        await HistorialHermano.findByIdAndUpdate(req.params.id, sanitized);

        const updatedPg = await db('historial_hermanos').where('id', req.params.id).first();
        await syncHistorialToUsuario(updatedPg);

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'MODIFICACIÓN EN PADRÓN',
            area: 'padron',
            modulo: 'Padrón',
            descripcion: `Actualización de ficha fraterna en Padrón Maestro`,
            detalles: {
                dni: updatedPg?.dni || existing.dni,
                nombres: `${updatedPg?.nombres || existing.nombres} ${updatedPg?.apellido_paterno || ''}`.trim(),
                etapa: updatedPg?.etapa_actual,
                estado: updatedPg?.estado_actual
            },
            fraternidadId: updatedPg?.fraternidad_id || existing.fraternidad_id
        });

        const enriched = await db('historial_hermanos as h')
            .leftJoin('usuarios as u', 'u.persona_id', 'h.id')
            .leftJoin('fraternidades as f', 'f.id', 'h.fraternidad_id')
            .where('h.id', req.params.id)
            .select(
                'h.*',
                'u.id as usuario_id',
                'u.activo as usuario_activo',
                'u.username as usuario_username',
                'f.nombre as fraternidad_nombre'
            )
            .first();

        res.status(200).json({
            success: true,
            message: 'Ficha actualizada correctamente.',
            item: formatEnrichedRow(enriched)
        });
    } catch (error) {
        console.error('Error actualizando historial_hermanos:', error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar ficha',
            error: error.message
        });
    }
});

// @route   DELETE /api/historial-hermanos/:id
// @desc    Eliminar ficha maestra
// @access  Private (Admin/Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const existing = await db('historial_hermanos').where('id', req.params.id).first();
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Ficha no encontrada' });
        }

        if (!isSuperAdmin(req.usuario)) {
            const userFrat = getUserFraternidadId(req.usuario);
            if (userFrat && existing.fraternidad_id && String(existing.fraternidad_id) !== String(userFrat)) {
                return res.status(403).json({ success: false, message: 'No autorizado para eliminar fichas de otra fraternidad.' });
            }
        }

        await db('usuarios').where('persona_id', req.params.id).update({ persona_id: null });
        await db('historial_hermanos').where('id', req.params.id).del();

        await registrarAuditoria({
            usuario: req.usuario,
            accion: 'FICHA ELIMINADA DE PADRÓN',
            area: 'padron',
            modulo: 'Padrón',
            descripcion: `Eliminó ficha fraterna de Padrón Maestro`,
            detalles: {
                dni: existing.dni,
                nombres: `${existing.nombres} ${existing.apellido_paterno || ''}`.trim()
            },
            fraternidadId: existing.fraternidad_id
        });

        res.status(200).json({
            success: true,
            message: 'Ficha eliminada correctamente.'
        });
    } catch (error) {
        console.error('Error eliminando ficha de historial_hermanos:', error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar ficha',
            error: error.message
        });
    }
});

module.exports = router;
