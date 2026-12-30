const express = require('express');
const router = express.Router();
const db = require('../db');
const Asistencia = require('../models/Asistencia');
const Usuario = require('../models/Usuario');
const { proteger, autorizarRoles } = require('../middleware/auth');
const { isSuperAdmin, getUserFraternidadId } = require('../utils/multiTenantFilter');
const { styleHeaderRow } = require('../utils/excelStyle');

function isCallerConsejoOrAdmin(usuario) {
    if (!usuario) return false;
    if (isSuperAdmin(usuario)) return true;
    if (['admin', 'consejo'].includes(String(usuario.rol || '').toLowerCase())) return true;
    return ['coordinador', 'vice-coordinador', 'secretario', 'tesorero', 'formador', 'animador'].includes(String(usuario.cargo || '').toLowerCase());
}

function formatPersonaDisplayName(a) {
    if (a?.persona) {
        const full = a.persona.nombreCompleto || `${a.persona.nombre || ''} ${a.persona.apellido || ''}`.trim();
        if (full) return full;
    }
    if (a?.usuario) {
        const full = a.usuario.nombreCompleto || `${a.usuario.nombre || ''} ${a.usuario.apellido || ''}`.trim();
        if (full) return full;
    }
    return a?.nombreInvitado ? `Invitado: ${a.nombreInvitado}` : 'Usuario Eliminado';
}

// @route   POST /api/asistencia
// @desc    Registrar asistencia
// @access  Private (Admin/Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { usuario, persona, personaId, fecha, tipoReunion, estado, metodoRegistro, observaciones } = req.body;
        const targetPersonaId = persona || personaId || null;

        let resolvedUsuarioId = usuario || null;
        let resolvedPersonaId = targetPersonaId;
        let fratId = req.usuario.fraternidadId || req.usuario.fraternidad_id;

        if (targetPersonaId) {
            const ficha = await db('historial_hermanos').where('id', targetPersonaId).first();
            if (!ficha) {
                return res.status(404).json({
                    success: false,
                    message: 'Ficha del padrón no encontrada'
                });
            }
            const userFrat = getUserFraternidadId(req.usuario);
            if (!isSuperAdmin(req.usuario) && userFrat && ficha.fraternidad_id && String(ficha.fraternidad_id) !== String(userFrat)) {
                return res.status(403).json({ success: false, message: 'No puedes registrar asistencia de otra fraternidad' });
            }
            fratId = ficha.fraternidad_id || fratId;
            if (!resolvedUsuarioId) {
                const linkedUser = await db('usuarios').where('persona_id', ficha.id).select('id').first();
                if (linkedUser) resolvedUsuarioId = linkedUser.id;
            }
        } else if (usuario) {
            const hermano = await Usuario.findById(usuario);
            if (!hermano) {
                return res.status(404).json({
                    success: false,
                    message: 'Usuario no encontrado'
                });
            }
            const userFrat = getUserFraternidadId(req.usuario);
            const hFrat = hermano.fraternidadId || hermano.fraternidad_id;
            if (!isSuperAdmin(req.usuario) && userFrat && hFrat && String(hFrat) !== String(userFrat)) {
                return res.status(403).json({ success: false, message: 'No puedes registrar asistencia de otra fraternidad' });
            }
            resolvedPersonaId = hermano.personaId || hermano.persona_id || null;
            fratId = hFrat || fratId;
        } else {
            return res.status(400).json({
                success: false,
                message: 'Debes indicar un hermano del padrón o un usuario'
            });
        }

        // Crear registro de asistencia
        const asistencia = await Asistencia.create({
            usuario: resolvedUsuarioId,
            persona: resolvedPersonaId,
            fecha: fecha || new Date(),
            tipoReunion,
            estado: estado || 'presente',
            presente: estado === 'presente',
            metodoRegistro,
            observaciones,
            registradoPor: req.usuario._id,
            fraternidadId: fratId
        });

        await asistencia.populate('usuario', 'nombre apellido foto');
        await asistencia.populate('persona');

        res.status(201).json({
            success: true,
            message: 'Asistencia registrada exitosamente',
            asistencia
        });
    } catch (error) {
        console.error(error);

        // Manejar error de duplicado
        if (error.code === 11000) {
            return res.status(400).json({
                success: false,
                message: 'Ya existe un registro de asistencia para este usuario en esta fecha y tipo de reunión'
            });
        }

        res.status(500).json({
            success: false,
            message: 'Error al registrar asistencia',
            error: error.message
        });
    }
});

// @route   POST /api/asistencia/lote
// @desc    Registrar asistencia masiva (por lote)
// @access  Private (Admin/Consejo)
router.post('/lote', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { asistencias, fecha, tipoReunion, tema } = req.body;
        const esSuperAdmin = req.usuario.rol === 'superadmin' || req.usuario.rol === 'admin_nacional';
        const qFrat = req.body.fraternidadId || req.query.fraternidadId;
        const targetFratId = esSuperAdmin && qFrat && qFrat !== 'all-peru' && qFrat !== 'all'
            ? qFrat
            : (req.usuario.fraternidadId || req.usuario.fraternidad_id);

        const fechaStr = String(fecha || '').trim();
        const fechaNormalizada = /^\d{4}-\d{2}-\d{2}$/.test(fechaStr)
            ? new Date(`${fechaStr}T12:00:00.000Z`)
            : (() => {
                const d = new Date(fecha);
                d.setHours(12, 0, 0, 0);
                return d;
            })();

        // Precargar vínculos persona_id <-> usuario_id en lote
        const personaIds = [...new Set(asistencias.map(a => a.personaId).filter(Boolean))];
        const usuarioIds = [...new Set(asistencias.map(a => a.usuarioId).filter(Boolean))];

        const userByPersona = new Map();
        const personaByUser = new Map();
        if (personaIds.length > 0 || usuarioIds.length > 0) {
            const users = await db('usuarios')
                .where(function () {
                    if (personaIds.length > 0) this.whereIn('persona_id', personaIds);
                    if (usuarioIds.length > 0) this.orWhereIn('id', usuarioIds);
                })
                .select('id', 'persona_id');
            for (const u of users) {
                if (u.persona_id) userByPersona.set(u.persona_id, u.id);
                if (u.id && u.persona_id) personaByUser.set(u.id, u.persona_id);
            }
        }

        const bulkOps = asistencias.map(asis => {
            const resolvedPersonaId = asis.personaId || (asis.usuarioId ? personaByUser.get(asis.usuarioId) : null) || null;
            const resolvedUsuarioId = asis.usuarioId || (resolvedPersonaId ? userByPersona.get(resolvedPersonaId) : null) || null;

            let filter;
            if (resolvedPersonaId || resolvedUsuarioId) {
                filter = { tipoReunion };
                if (resolvedPersonaId) filter.persona = resolvedPersonaId;
                if (resolvedUsuarioId) filter.usuario = resolvedUsuarioId;
            } else {
                filter = {
                    nombreInvitado: asis.nombreInvitado,
                    tipoReunion
                };
            }

            const setFields = {
                usuario: resolvedUsuarioId,
                persona: resolvedPersonaId,
                nombreInvitado: asis.nombreInvitado || null,
                fecha: fechaNormalizada,
                tipoReunion,
                estado: asis.estado || 'presente',
                presente: asis.estado === 'presente',
                metodoRegistro: 'manual_web',
                registradoPor: req.usuario._id,
                fraternidadId: targetFratId
            };

            if (asis.observaciones !== undefined || tema !== undefined) {
                setFields.observaciones = asis.observaciones !== undefined ? asis.observaciones : tema;
            }

            return {
                updateOne: {
                    filter,
                    update: { $set: setFields },
                    upsert: true
                }
            };
        });

        await Asistencia.bulkWrite(bulkOps);

        res.status(201).json({
            success: true,
            message: 'Asistencia masiva procesada exitosamente'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al procesar asistencia masiva',
            error: error.message
        });
    }
});

// @route   POST /api/asistencia/qr
// @desc    Registrar asistencia mediante código QR
// @access  Private (Admin/Consejo)
router.post('/qr', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { qrData, tipoReunion } = req.body;

        // Parsear datos del QR
        const datosQR = JSON.parse(qrData);
        const usuarioId = datosQR.id;

        // Verificar que el usuario existe
        const hermano = await Usuario.findById(usuarioId);
        if (!hermano) {
            return res.status(404).json({
                success: false,
                message: 'Usuario no encontrado'
            });
        }

        const userFrat = getUserFraternidadId(req.usuario);
        const hFrat = hermano.fraternidadId || hermano.fraternidad_id;
        if (!isSuperAdmin(req.usuario) && userFrat && hFrat && String(hFrat) !== String(userFrat)) {
            return res.status(403).json({
                success: false,
                message: 'No puedes registrar asistencia QR de un hermano de otra fraternidad'
            });
        }

        // Crear registro de asistencia
        const asistencia = await Asistencia.create({
            usuario: usuarioId,
            persona: hermano.personaId || hermano.persona_id || null,
            fecha: new Date(),
            tipoReunion: tipoReunion || 'semanal',
            presente: true,
            metodoRegistro: 'qr',
            registradoPor: req.usuario._id,
            fraternidadId: hermano.fraternidadId || hermano.fraternidad_id || req.usuario.fraternidadId || req.usuario.fraternidad_id
        });

        await asistencia.populate('usuario', 'nombre apellido foto');
        await asistencia.populate('persona');

        res.status(201).json({
            success: true,
            message: `Asistencia registrada para ${hermano.nombreCompleto}`,
            asistencia
        });
    } catch (error) {
        console.error(error);

        if (error.code === 11000) {
            return res.status(400).json({
                success: false,
                message: 'La asistencia ya fue registrada'
            });
        }

        res.status(500).json({
            success: false,
            message: 'Error al registrar asistencia por QR',
            error: error.message
        });
    }
});

// @route   GET /api/asistencia
// @desc    Obtener registros de asistencia
// @access  Private
router.get('/', proteger, async (req, res) => {
    try {
        const { fecha, tipoReunion, usuario } = req.query;
        const esSuper = isSuperAdmin(req.usuario);
        const puedeVerOtros = isCallerConsejoOrAdmin(req.usuario);
        const selfId = String(req.usuario._id || req.usuario.id);

        // Construir filtro
        const filtro = {};
        if (fecha) filtro.fecha = { $gte: new Date(fecha) };
        if (tipoReunion) filtro.tipoReunion = tipoReunion;
        if (usuario) {
            if (!puedeVerOtros && String(usuario) !== selfId) {
                return res.status(403).json({ success: false, message: 'No tienes permiso para ver asistencias de otros hermanos' });
            }
            const targetUser = await db('usuarios').where('id', usuario).select('id', 'persona_id', 'fraternidad_id').first();
            const myFrat = getUserFraternidadId(req.usuario);
            if (targetUser && !esSuper && myFrat && targetUser.fraternidad_id && String(targetUser.fraternidad_id) !== String(myFrat)) {
                return res.status(403).json({ success: false, message: 'No tienes permiso sobre usuarios de otra fraternidad' });
            }
            if (targetUser?.persona_id) {
                filtro.$or = [{ usuario: targetUser.id }, { persona: targetUser.persona_id }];
            } else {
                filtro.usuario = usuario;
            }
        } else if (!puedeVerOtros) {
            if (req.usuario.personaId || req.usuario.persona_id) {
                filtro.$or = [{ usuario: selfId }, { persona: req.usuario.personaId || req.usuario.persona_id }];
            } else {
                filtro.usuario = selfId;
            }
        }

        // Filtro Multi-Tenant: Superadmin puede ver todo o filtrar por fraternidadId, locales ven solo la suya
        if (esSuper) {
            if (req.query.fraternidadId && req.query.fraternidadId !== 'all-peru' && req.query.fraternidadId !== 'all') {
                filtro.fraternidadId = req.query.fraternidadId;
            }
        } else {
            const fratId = getUserFraternidadId(req.usuario);
            if (fratId) {
                filtro.fraternidadId = fratId;
            }
        }

        const asistencias = await Asistencia.find(filtro)
            .populate('usuario', 'nombre apellido foto')
            .populate('persona')
            .populate('registradoPor', 'nombre apellido')
            .sort({ fecha: -1 });

        res.status(200).json({
            success: true,
            count: asistencias.length,
            asistencias
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener asistencias',
            error: error.message
        });
    }
});

// @route   GET /api/asistencia/estadisticas/:usuarioId
// @desc    Obtener estadísticas de asistencia de un usuario
// @access  Private
router.get('/estadisticas/:usuarioId', proteger, async (req, res) => {
    try {
        const { usuarioId } = req.params;
        const selfId = String(req.usuario._id || req.usuario.id);
        const puedeVerOtros = isCallerConsejoOrAdmin(req.usuario);
        if (!puedeVerOtros && String(usuarioId) !== selfId) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para ver estadísticas de otros hermanos' });
        }

        const targetUser = await db('usuarios').where('id', usuarioId).select('id', 'persona_id', 'fraternidad_id').first();
        const myFrat = getUserFraternidadId(req.usuario);
        if (targetUser && !isSuperAdmin(req.usuario) && myFrat && targetUser.fraternidad_id && String(targetUser.fraternidad_id) !== String(myFrat)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso sobre usuarios de otra fraternidad' });
        }
        const personaId = targetUser?.persona_id || null;

        const baseScope = (builder) => {
            builder.where('usuario_id', usuarioId);
            if (personaId) builder.orWhere('persona_id', personaId);
        };

        const rows = await db('asistencias')
            .where(baseScope)
            .select('tipo_reunion', 'presente');

        let totalAsistencias = 0;
        let totalFaltas = 0;
        const porTipoMap = new Map();

        for (const r of rows) {
            if (r.presente) totalAsistencias += 1;
            else totalFaltas += 1;

            const tipo = r.tipo_reunion || 'semanal';
            if (!porTipoMap.has(tipo)) {
                porTipoMap.set(tipo, { _id: tipo, total: 0, presentes: 0 });
            }
            const entry = porTipoMap.get(tipo);
            entry.total += 1;
            if (r.presente) entry.presentes += 1;
        }

        const porTipo = Array.from(porTipoMap.values());

        res.status(200).json({
            success: true,
            estadisticas: {
                totalAsistencias,
                totalFaltas,
                porcentajeAsistencia: totalAsistencias + totalFaltas > 0
                    ? ((totalAsistencias / (totalAsistencias + totalFaltas)) * 100).toFixed(2)
                    : 0,
                porTipo
            }
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener estadísticas',
            error: error.message
        });
    }
});

// @route   GET /api/asistencia/exportar
// @desc    Exportar reporte de asistencias a Excel
// @access  Private (Admin/Consejo)
router.get('/exportar', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { fechaInicio, fechaFin } = req.query;
        let filtro = {};

        const esSuperAdmin = req.usuario.rol === 'superadmin' || req.usuario.rol === 'admin_nacional';
        if (esSuperAdmin) {
            if (req.query.fraternidadId && req.query.fraternidadId !== 'all-peru' && req.query.fraternidadId !== 'all') {
                filtro.fraternidadId = req.query.fraternidadId;
            }
        } else {
            const fratId = req.usuario.fraternidadId || req.usuario.fraternidad_id;
            if (fratId) filtro.fraternidadId = fratId;
        }

        if (fechaInicio && fechaFin) {
            const start = new Date(`${String(fechaInicio).slice(0, 10)}T00:00:00`);
            const end = new Date(`${String(fechaFin).slice(0, 10)}T23:59:59`);
            filtro.fecha = { $gte: start, $lte: end };
        }

        const ExcelJS = require('exceljs');
        const workbook = new ExcelJS.Workbook();
        const resumenSheet = workbook.addWorksheet('Resumen por Hermano');
        const worksheet = workbook.addWorksheet('Detalle Asistencias');

        resumenSheet.columns = [
            { header: 'Hermano / Invitado', key: 'hermano', width: 34 },
            { header: 'Total Registros', key: 'total', width: 16 },
            { header: 'Presentes', key: 'presentes', width: 13 },
            { header: 'Tardanzas', key: 'tardanzas', width: 13 },
            { header: 'Justificados / Permisos', key: 'justificados', width: 22 },
            { header: 'Faltas / Ausentes', key: 'faltas', width: 18 },
            { header: '% Asistencia', key: 'porcentaje', width: 15 },
        ];
        styleHeaderRow(resumenSheet);

        worksheet.columns = [
            { header: 'Fecha', key: 'fecha', width: 15 },
            { header: 'Hermano / Invitado', key: 'hermano', width: 32 },
            { header: 'Tipo Reunión', key: 'tipo', width: 18 },
            { header: 'Estado', key: 'estado', width: 14 },
            { header: 'Método', key: 'metodo', width: 15 },
            { header: 'Tema / Observaciones', key: 'observaciones', width: 32 },
        ];
        styleHeaderRow(worksheet);

        const asistencias = await Asistencia.find(filtro)
            .populate('usuario', 'nombre apellido')
            .populate('persona')
            .sort({ fecha: -1 });

        const summaryMap = new Map();

        asistencias.forEach(a => {
            const displayName = formatPersonaDisplayName(a);
            const rawEstado = String(a.estado || '').toLowerCase().trim();
            const resolvedEstado = rawEstado || (a.presente ? 'presente' : 'falta');

            const key = a.persona?._id || a.persona?.id || a.usuario?._id || a.usuario?.id || displayName.toLowerCase();
            if (!summaryMap.has(String(key))) {
                summaryMap.set(String(key), {
                    hermano: displayName,
                    total: 0,
                    presentes: 0,
                    tardanzas: 0,
                    justificados: 0,
                    faltas: 0
                });
            }
            const agg = summaryMap.get(String(key));
            agg.total += 1;
            if (resolvedEstado === 'presente' || (a.presente && !['tardanza', 'justificado', 'permiso'].includes(resolvedEstado))) {
                agg.presentes += 1;
            } else if (resolvedEstado === 'tardanza') {
                agg.tardanzas += 1;
            } else if (resolvedEstado === 'justificado' || resolvedEstado === 'permiso') {
                agg.justificados += 1;
            } else {
                agg.faltas += 1;
            }

            worksheet.addRow({
                fecha: a.fecha ? String(a.fecha).slice(0, 10).split('-').reverse().join('/') : '',
                hermano: displayName,
                tipo: a.tipoReunion,
                estado: resolvedEstado.charAt(0).toUpperCase() + resolvedEstado.slice(1),
                metodo: a.metodoRegistro,
                observaciones: a.observaciones || ''
            });
        });

        const sortedResumen = Array.from(summaryMap.values()).sort((a, b) =>
            a.hermano.localeCompare(b.hermano, 'es', { sensitivity: 'base' })
        );

        let sumTotal = 0;
        let sumPresentes = 0;
        let sumTardanzas = 0;
        let sumJustificados = 0;
        let sumFaltas = 0;

        sortedResumen.forEach((item) => {
            const efectivos = item.presentes + item.tardanzas;
            const pct = item.total > 0 ? Number(((efectivos / item.total) * 100).toFixed(1)) : 0;
            sumTotal += item.total;
            sumPresentes += item.presentes;
            sumTardanzas += item.tardanzas;
            sumJustificados += item.justificados;
            sumFaltas += item.faltas;

            resumenSheet.addRow({
                hermano: item.hermano,
                total: item.total,
                presentes: item.presentes,
                tardanzas: item.tardanzas,
                justificados: item.justificados,
                faltas: item.faltas,
                porcentaje: `${pct}%`
            });
        });

        if (sortedResumen.length > 0) {
            const pctGlobal = sumTotal > 0 ? Number((((sumPresentes + sumTardanzas) / sumTotal) * 100).toFixed(1)) : 0;
            resumenSheet.addRow({});
            const totalRow = resumenSheet.addRow({
                hermano: `TOTAL GENERAL (${sortedResumen.length} hermanos)`,
                total: sumTotal,
                presentes: sumPresentes,
                tardanzas: sumTardanzas,
                justificados: sumJustificados,
                faltas: sumFaltas,
                porcentaje: `${pctGlobal}%`
            });
            totalRow.font = { bold: true };
        }

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=asistencias.xlsx');

        await workbook.xlsx.write(res);
        res.end();

    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al exportar excel',
            error: error.message
        });
    }
});

// @route   DELETE /api/asistencia/:id
// @desc    Eliminar un registro de asistencia (ej. invitado especial)
// @access  Private (Admin/Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const reg = await Asistencia.findById(req.params.id);
        if (!reg) {
            return res.status(404).json({ success: false, message: 'Registro no encontrado' });
        }
        const myFrat = getUserFraternidadId(req.usuario);
        const regFrat = reg.fraternidadId || reg.fraternidad_id;
        if (!isSuperAdmin(req.usuario) && myFrat && regFrat && String(regFrat) !== String(myFrat)) {
            return res.status(403).json({ success: false, message: 'No puedes eliminar asistencias de otra fraternidad' });
        }
        await reg.deleteOne();
        res.status(200).json({ success: true, message: 'Registro eliminado' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Error al eliminar registro', error: error.message });
    }
});

module.exports = router;
