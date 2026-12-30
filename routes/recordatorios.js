const express = require('express');
const router = express.Router();
const { proteger, autorizarRoles } = require('../middleware/auth');
const { isSuperAdmin, getUserFraternidadId, isAllFilter } = require('../utils/multiTenantFilter');
const {
    getTodayBirthdays,
    getUpcomingReminderEvents,
    sendDailyReminders
} = require('../services/dailyReminders');

function resolveScopeFratId(req) {
    if (isSuperAdmin(req.usuario)) {
        const qFrat = req.query?.fraternidadId || req.body?.fraternidadId;
        return isAllFilter(qFrat) ? null : qFrat;
    }
    return getUserFraternidadId(req.usuario);
}

// @route   GET /api/recordatorios/cron
// @desc    Ejecutar recordatorios diarios automáticos (Vercel Cron)
// @access  Private (CRON_SECRET)
router.get('/cron', async (req, res) => {
    try {
        const cronSecret = process.env.CRON_SECRET;
        if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) {
            return res.status(401).json({ success: false, message: 'No autorizado para ejecutar cron' });
        }

        const force = req.query.force === 'true';
        const summary = await sendDailyReminders({ force });
        res.json({
            success: true,
            message: summary.skipped ? summary.reason : 'Recordatorios diarios procesados correctamente',
            data: summary
        });
    } catch (error) {
        console.error('Error en cron de recordatorios diarios:', error);
        res.status(500).json({
            success: false,
            message: 'Error al procesar recordatorios diarios',
            error: error.message
        });
    }
});

// @route   GET /api/recordatorios/hoy
// @desc    Obtener cumpleaños del día (desde Padrón y cuentas) y encuentros de hoy/mañana
// @access  Private
router.get('/hoy', proteger, async (req, res) => {
    try {
        const fraternidadId = resolveScopeFratId(req);
        const { fechaLima, cumpleanos } = await getTodayBirthdays({ fraternidadId });
        const { mananaLima, eventos } = await getUpcomingReminderEvents({
            fraternidadId,
            allowNational: true
        });

        const isCouncil =
            isSuperAdmin(req.usuario) ||
            ['admin', 'consejo'].includes(req.usuario?.rol) ||
            ['coordinador', 'vice-coordinador', 'secretario', 'tesorero', 'formador', 'animador'].includes(req.usuario?.cargo);

        const visibleEventos = isCouncil
            ? eventos
            : eventos.filter((ev) => ev.visibilidad !== 'consejo');

        res.json({
            success: true,
            fechaLima,
            mananaLima,
            cumpleanos,
            eventos: visibleEventos
        });
    } catch (error) {
        console.error('Error al consultar recordatorios de hoy:', error);
        res.status(500).json({
            success: false,
            message: 'Error al consultar recordatorios de hoy'
        });
    }
});

// @route   POST /api/recordatorios/enviar
// @desc    Enviar manualmente notificaciones push de cumpleaños y encuentros de hoy/mañana
// @access  Private (Admin / Consejo)
router.post('/enviar', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const fraternidadId = resolveScopeFratId(req);
        const summary = await sendDailyReminders({
            force: true,
            fraternidadId,
            actorUsuario: req.usuario
        });

        res.json({
            success: true,
            message:
                summary.notificacionesEnviadas > 0
                    ? `Recordatorios enviados (${summary.notificacionesEnviadas} notificaciones push).`
                    : 'No había cumpleaños ni encuentros pendientes o dispositivos con notificaciones activas.',
            data: summary
        });
    } catch (error) {
        console.error('Error al enviar recordatorios manuales:', error);
        res.status(500).json({
            success: false,
            message: 'Error al enviar recordatorios manuales'
        });
    }
});

module.exports = router;
