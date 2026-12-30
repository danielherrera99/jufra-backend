const cron = require('node-cron');
const { syncAllSocialData } = require('../services/socialSync');
const { sendDailyReminders } = require('../services/dailyReminders');

// En servidor continuo local: 02:00, 08:00, 14:00 y 20:00 (America/Lima)
const cronSchedule = '0 2,8,14,20 * * *';
const remindersSchedule = '0 8 * * *';

function startCronJobs() {
    console.log(`[Cron] Tarea automática programada: Recopilación de métricas (Hora: ${cronSchedule})`);
    console.log(`[Cron] Tarea automática programada: Recordatorios diarios (Hora: ${remindersSchedule})`);

    cron.schedule(cronSchedule, async () => {
        console.log('[Cron] Ejecutando recopilación de métricas sociales...');
        try {
            const summary = await syncAllSocialData();
            console.log(`[Cron] ¡Recopilación completa para ${summary.fecha}!`);
        } catch (error) {
            console.error('[Cron] Error grave durante la recopilación:', error);
        }
    }, {
        timezone: 'America/Lima'
    });

    cron.schedule(remindersSchedule, async () => {
        console.log('[Cron] Ejecutando envío de recordatorios diarios (cumpleaños y encuentros)...');
        try {
            const summary = await sendDailyReminders();
            console.log('[Cron] Recordatorios diarios procesados:', summary);
        } catch (error) {
            console.error('[Cron] Error enviando recordatorios diarios:', error);
        }
    }, {
        timezone: 'America/Lima'
    });
}

module.exports = { startCronJobs };
