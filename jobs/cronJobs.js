const cron = require('node-cron');
const { syncAllSocialData } = require('../services/socialSync');

// En servidor continuo local: 02:00, 08:00, 14:00 y 20:00 (America/Lima)
const cronSchedule = '0 2,8,14,20 * * *';

function startCronJobs() {
    console.log(`[Cron] Tarea automática programada: Recopilación de métricas (Hora: ${cronSchedule})`);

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
}

module.exports = { startCronJobs };
