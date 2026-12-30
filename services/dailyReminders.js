const db = require('../db');
const { enviarNotificacionGrupal } = require('../utils/expoPush');
const { registrarAuditoria } = require('../utils/auditoria');

const TIMEZONE = 'America/Lima';

/**
 * Calcula fecha actual y de mañana en zona horaria America/Lima (YYYY-MM-DD).
 */
function getLimaDateContext(now = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    });
    const todayStr = formatter.format(now);
    const [y, m, d] = todayStr.split('-').map((n) => Number.parseInt(n, 10));

    // Mediodía UTC del día de hoy para evitar corrimientos al sumar 1 día
    const tomorrowDate = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
    const tomorrowStr = [
        tomorrowDate.getUTCFullYear(),
        String(tomorrowDate.getUTCMonth() + 1).padStart(2, '0'),
        String(tomorrowDate.getUTCDate()).padStart(2, '0')
    ].join('-');

    return {
        todayStr,
        tomorrowStr,
        month: m,
        day: d
    };
}

/**
 * Obtiene los cumpleaños de hoy desde `historial_hermanos` (activos e intermitentes)
 * y complementa con cuentas activas de `usuarios` no vinculadas a un registro del padrón.
 */
async function getTodayBirthdays({ fraternidadId = null } = {}) {
    const { todayStr, month, day } = getLimaDateContext();

    let qPadron = db('historial_hermanos')
        .select('id', 'nombres', 'apellido_paterno', 'apellido_materno', 'fraternidad_id', 'etapa_actual', 'estado_actual')
        .whereIn('estado_actual', ['activo', 'intermitente'])
        .whereNotNull('fecha_nacimiento')
        .whereRaw('EXTRACT(MONTH FROM fecha_nacimiento) = ?', [month])
        .whereRaw('EXTRACT(DAY FROM fecha_nacimiento) = ?', [day]);

    if (fraternidadId) {
        qPadron = qPadron.where('fraternidad_id', fraternidadId);
    }

    const padronRows = await qPadron;
    const seenPersonaIds = new Set();
    const results = [];

    for (const row of padronRows) {
        seenPersonaIds.add(String(row.id));
        const nombreCompleto = [row.nombres, row.apellido_paterno, row.apellido_materno]
            .filter(Boolean)
            .join(' ')
            .trim();
        results.push({
            id: row.id,
            nombre: row.nombres,
            apellido: [row.apellido_paterno, row.apellido_materno].filter(Boolean).join(' ').trim(),
            nombreCompleto,
            fraternidadId: row.fraternidad_id || null,
            origen: 'padron'
        });
    }

    let qUsers = db('usuarios')
        .select('id', 'nombre', 'apellido', 'fraternidad_id', 'persona_id')
        .where('activo', true)
        .whereNotNull('fecha_nacimiento')
        .whereRaw('EXTRACT(MONTH FROM fecha_nacimiento) = ?', [month])
        .whereRaw('EXTRACT(DAY FROM fecha_nacimiento) = ?', [day]);

    if (fraternidadId) {
        qUsers = qUsers.where('fraternidad_id', fraternidadId);
    }

    const userRows = await qUsers;
    for (const u of userRows) {
        if (u.persona_id && seenPersonaIds.has(String(u.persona_id))) {
            continue;
        }
        const nombreCompleto = `${u.nombre || ''} ${u.apellido || ''}`.trim();
        const existsByName = results.some(
            (item) => item.nombreCompleto.toLowerCase() === nombreCompleto.toLowerCase() &&
                String(item.fraternidadId || '') === String(u.fraternidad_id || '')
        );
        if (existsByName) continue;

        results.push({
            id: u.id,
            nombre: u.nombre,
            apellido: u.apellido,
            nombreCompleto,
            fraternidadId: u.fraternidad_id || null,
            origen: 'usuario'
        });
    }

    return { fechaLima: todayStr, cumpleanos: results };
}

/**
 * Obtiene eventos programados para hoy o mañana (excluyendo eventos solo-web).
 */
async function getUpcomingReminderEvents({ fraternidadId = null, allowNational = true } = {}) {
    const { todayStr, tomorrowStr } = getLimaDateContext();

    let q = db('eventos')
        .select('id', 'titulo', 'fecha', 'hora', 'lugar', 'tipo', 'visibilidad', 'fraternidad_id', 'es_nacional')
        .whereRaw('fecha::date IN (?, ?)', [todayStr, tomorrowStr])
        .whereRaw("(visibilidad IS NULL OR visibilidad <> 'web')")
        .orderBy('fecha', 'asc')
        .orderBy('hora', 'asc');

    if (fraternidadId) {
        if (allowNational) {
            q = q.where((qb) => {
                qb.where('fraternidad_id', fraternidadId).orWhere('es_nacional', true);
            });
        } else {
            q = q.where('fraternidad_id', fraternidadId);
        }
    }

    const rows = await q;
    const eventos = rows.map((ev) => {
        const fechaIso = ev.fecha instanceof Date
            ? ev.fecha.toISOString().split('T')[0]
            : String(ev.fecha || '').split('T')[0];
        return {
            id: ev.id,
            titulo: ev.titulo,
            fecha: fechaIso,
            hora: ev.hora || '',
            lugar: ev.lugar || 'Parroquia',
            tipo: ev.tipo || 'reunion',
            visibilidad: ev.visibilidad || 'todos',
            fraternidadId: ev.fraternidad_id || null,
            esNacional: Boolean(ev.es_nacional),
            esHoy: fechaIso === todayStr,
            esManana: fechaIso === tomorrowStr
        };
    });

    return { fechaLima: todayStr, mananaLima: tomorrowStr, eventos };
}

async function alreadyRanGlobalReminders(todayStr) {
    try {
        const existing = await db('auditoria_accesos')
            .where('accion', 'CRON_RECORDATORIOS_DIARIOS')
            .whereRaw("detalles::text LIKE ?", [`%${todayStr}%`])
            .first();
        return Boolean(existing);
    } catch {
        return false;
    }
}

function formatHumanList(names) {
    if (names.length === 0) return '';
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} y ${names[1]}`;
    return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

/**
 * Envía recordatorios push diarios de cumpleaños del padrón y encuentros de hoy/mañana.
 */
async function sendDailyReminders({ force = false, fraternidadId = null, actorUsuario = null } = {}) {
    const { fechaLima, cumpleanos } = await getTodayBirthdays({ fraternidadId });
    const { eventos } = await getUpcomingReminderEvents({ fraternidadId, allowNational: true });

    if (!force && !fraternidadId) {
        const alreadySent = await alreadyRanGlobalReminders(fechaLima);
        if (alreadySent) {
            return {
                fechaLima,
                skipped: true,
                reason: 'Ya se enviaron los recordatorios diarios correspondientes a hoy.',
                cumpleanosCount: cumpleanos.length,
                eventosCount: eventos.length,
                notificacionesEnviadas: 0
            };
        }
    }

    let pushUsersQuery = db('usuarios')
        .select('id', 'rol', 'cargo', 'fraternidad_id', 'expo_push_token')
        .where('activo', true)
        .whereNotNull('expo_push_token')
        .where('expo_push_token', 'like', 'ExponentPushToken%');

    if (fraternidadId) {
        pushUsersQuery = pushUsersQuery.where('fraternidad_id', fraternidadId);
    }

    const pushUsers = await pushUsersQuery;
    const cargosConsejo = new Set(['coordinador', 'vice-coordinador', 'secretario', 'tesorero', 'formador', 'animador']);

    const getTokensForScope = ({ targetFratId = null, esNacional = false, onlyConsejo = false }) => {
        const tokens = [];
        for (const u of pushUsers) {
            if (onlyConsejo) {
                const isCouncilMember =
                    ['admin', 'consejo', 'superadmin', 'admin_nacional'].includes(u.rol) ||
                    cargosConsejo.has(u.cargo);
                if (!isCouncilMember) continue;
            }
            if (!esNacional && targetFratId && String(u.fraternidad_id || '') !== String(targetFratId)) {
                continue;
            }
            tokens.push(u.expo_push_token);
        }
        return [...new Set(tokens)];
    };

    let notificationsSent = 0;

    // 1. Cumpleaños agrupados por fraternidad
    const birthdaysByFrat = new Map();
    for (const b of cumpleanos) {
        const key = String(b.fraternidadId || 'global');
        if (!birthdaysByFrat.has(key)) birthdaysByFrat.set(key, []);
        birthdaysByFrat.get(key).push(b);
    }

    for (const [fratKey, list] of birthdaysByFrat.entries()) {
        const targetFratId = fratKey === 'global' ? null : fratKey;
        const tokens = getTokensForScope({
            targetFratId,
            esNacional: !targetFratId,
            onlyConsejo: false
        });
        if (tokens.length === 0) continue;

        const names = list.map((b) => b.nombreCompleto).filter(Boolean);
        const body =
            names.length === 1
                ? `Hoy celebramos el cumpleaños de ${names[0]}. ¡Envíale un abrazo fraterno en Paz y Bien!`
                : `Hoy celebran su cumpleaños ${formatHumanList(names)}. ¡Oremos y felicitémoslos en Paz y Bien!`;

        await enviarNotificacionGrupal(
            tokens,
            '🎂 ¡Feliz Cumpleaños en Fraternidad!',
            body,
            { tipo: 'cumpleanos', fecha: fechaLima }
        );
        notificationsSent += tokens.length;
    }

    // 2. Recordatorios de encuentros de hoy o mañana
    for (const ev of eventos) {
        const tokens = getTokensForScope({
            targetFratId: ev.fraternidadId,
            esNacional: ev.esNacional,
            onlyConsejo: ev.visibilidad === 'consejo'
        });
        if (tokens.length === 0) continue;

        const prefix = ev.esHoy ? '📅 ¡Hoy nos encontramos!' : '📅 Recordatorio para mañana';
        const timePart = ev.hora ? ` a las ${ev.hora}` : '';
        const placePart = ev.lugar ? ` · ${ev.lugar}` : '';

        await enviarNotificacionGrupal(
            tokens,
            `${prefix}: ${ev.titulo}`,
            `Te esperamos${timePart}${placePart}. ¡Paz y Bien!`,
            { id: ev.id, tipo: 'evento', fecha: ev.fecha }
        );
        notificationsSent += tokens.length;
    }

    await registrarAuditoria({
        usuario: actorUsuario,
        actorNombre: actorUsuario ? undefined : 'Sistema (Cron)',
        accion: actorUsuario ? 'RECORDATORIOS_ENVIADOS_MANUAL' : 'CRON_RECORDATORIOS_DIARIOS',
        area: 'padron',
        modulo: 'Recordatorios',
        descripcion: `Recordatorios procesados para ${fechaLima}: ${cumpleanos.length} cumpleaños, ${eventos.length} eventos, ${notificationsSent} envíos push.`,
        detalles: {
            fechaLima,
            cumpleanosCount: cumpleanos.length,
            eventosCount: eventos.length,
            notificacionesEnviadas: notificationsSent
        },
        fraternidadId: fraternidadId || actorUsuario?.fraternidadId || null
    });

    return {
        fechaLima,
        skipped: false,
        cumpleanosCount: cumpleanos.length,
        eventosCount: eventos.length,
        notificacionesEnviadas: notificationsSent
    };
}

module.exports = {
    getLimaDateContext,
    getTodayBirthdays,
    getUpcomingReminderEvents,
    sendDailyReminders
};
