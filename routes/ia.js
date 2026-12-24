const express = require('express');
const router = express.Router();
const { proteger, autorizarRoles } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/security');

const publicChatLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 15,
    keyPrefix: 'ia-public-chat',
    message: 'Has enviado muchos mensajes seguidos al Asistente Seráfico. Espera unos minutos e intenta de nuevo.'
});

const adminAssistantLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 40,
    keyPrefix: 'ia-admin-chat',
    message: 'Límite temporal de consultas al Asistente IA alcanzado. Intenta en unos minutos.'
});

async function callGeminiRest(promptText, models = ['gemini-2.5-flash', 'gemini-3-flash-preview', 'gemini-2.0-flash']) {
    const apiKey = process.env.GEMINI_API_KEY ? String(process.env.GEMINI_API_KEY).trim() : '';
    if (!apiKey) {
        const err = new Error('GEMINI_API_KEY no está configurada en el servidor.');
        err.code = 'IA_NOT_CONFIGURED';
        throw err;
    }

    const refererUrl = `${(process.env.FRONTEND_URL || 'https://jufrapomalca.vercel.app').replace(/\/+$/, '')}/`;
    let lastError = null;
    for (const modelName of models) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 25000);
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Referer': refererUrl
                },
                body: JSON.stringify({
                    contents: [{ role: 'user', parts: [{ text: promptText }] }]
                }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (!response.ok) {
                const body = await response.json().catch(() => ({}));
                const err = new Error(body?.error?.message || `HTTP ${response.status}`);
                err.httpStatus = response.status;
                lastError = err;
                console.warn(`Gemini modelo ${modelName} falló (${response.status}):`, err.message);
                continue;
            }

            const data = await response.json();
            const text = data?.candidates?.[0]?.content?.parts
                ?.map((p) => p?.text || '')
                .join('')
                .trim();

            if (!text) {
                lastError = new Error('Respuesta vacía del modelo');
                continue;
            }

            return text;
        } catch (err) {
            clearTimeout(timeoutId);
            lastError = err;
        }
    }

    throw lastError || new Error('No se pudo conectar con el servicio de IA.');
}

// @route   POST /api/ia/chat
// @desc    Chatbot público de la web ("Asistente Seráfico") sin exponer API keys en el cliente
// @access  Public (con Rate Limit estricto)
router.post('/chat', publicChatLimiter, async (req, res) => {
    try {
        const message = String(req.body?.message || '').trim();
        if (!message) {
            return res.status(400).json({ success: false, message: 'El mensaje es requerido.' });
        }
        if (message.length > 1000) {
            return res.status(400).json({ success: false, message: 'El mensaje supera el límite de 1000 caracteres.' });
        }

        const systemInstruction = [
            'Eres el "Asistente Seráfico", un chatbot amigable integrado en la web de la Juventud Franciscana (JUFRA) de Pomalca, Perú.',
            'Nuestra sede es la Parroquia María del Perpetuo Socorro (Pomalca, Chiclayo).',
            'Tu misión es ayudar a los visitantes a conocer la JUFRA Perú (etapas: Aspirante, Iniciación/Iniciado, Aceptación/En Formación, Compromiso/Promesado; edades juveniles 14 a 30 años; espiritualidad de San Francisco y Santa Clara de Asís; reuniones dominicales a las 5:00 PM en los salones parroquiales).',
            'Siempre saluda con "Paz y bien". Sé conciso, alegre y amable.'
        ].join('\n');

        const prompt = `${systemInstruction}\n\nUsuario: ${message}`;
        const reply = await callGeminiRest(prompt, ['gemini-2.5-flash', 'gemini-3-flash-preview', 'gemini-2.0-flash']);
        res.json({ success: true, reply });
    } catch (error) {
        if (error.code === 'IA_NOT_CONFIGURED') {
            return res.status(503).json({
                success: false,
                code: 'IA_NOT_CONFIGURED',
                message: 'El Asistente Seráfico está en mantenimiento temporal.'
            });
        }
        console.error('Error en /api/ia/chat:', error.message);
        res.status(502).json({
            success: false,
            code: error.httpStatus ? `UPSTREAM_${error.httpStatus}` : 'UPSTREAM_ERROR',
            message: 'No se pudo obtener respuesta en este momento.'
        });
    }
});

// @route   POST /api/ia/asistente
// @desc    Asistente IA privado del Consejo/Administración (Web y Móvil)
// @access  Private (Admin/Consejo)
router.post('/asistente', proteger, autorizarRoles('admin', 'consejo'), adminAssistantLimiter, async (req, res) => {
    try {
        const message = String(req.body?.message || '').trim();
        const fraternidadNombre = String(req.body?.fraternidadNombre || 'JUFRA Pomalca').slice(0, 120);
        const history = Array.isArray(req.body?.history) ? req.body.history.slice(-8) : [];

        if (!message) {
            return res.status(400).json({ success: false, message: 'El mensaje es requerido.' });
        }
        if (message.length > 4000) {
            return res.status(400).json({ success: false, message: 'El mensaje supera el límite permitido.' });
        }

        const systemInstruction = `Eres un asistente virtual llamado "Asistente Seráfico" para la Juventud Franciscana (${fraternidadNombre}), con espiritualidad de San Francisco y Santa Clara de Asís. Tu tono debe ser amable, franciscano y práctico para los líderes del consejo al redactar comunicados, actas, esquemas de formación y oraciones.`;
        const recentHistory = history
            .filter((m) => m && typeof m.content === 'string')
            .map((m) => `${m.role === 'user' ? 'Usuario' : 'Asistente Seráfico'}: ${String(m.content).slice(0, 1500)}`)
            .join('\n\n');

        const prompt = recentHistory
            ? `${systemInstruction}\n\n${recentHistory}\n\nUsuario: ${message}\n\nAsistente Seráfico:`
            : `${systemInstruction}\n\nUsuario: ${message}\n\nAsistente Seráfico:`;

        const reply = await callGeminiRest(prompt, ['gemini-2.5-flash', 'gemini-3-flash-preview', 'gemini-2.0-flash']);
        res.json({ success: true, reply });
    } catch (error) {
        if (error.code === 'IA_NOT_CONFIGURED') {
            return res.status(503).json({
                success: false,
                code: 'IA_NOT_CONFIGURED',
                message: 'El servidor no tiene configurada la variable GEMINI_API_KEY.'
            });
        }
        console.error('Error en /api/ia/asistente:', error.message);
        res.status(502).json({
            success: false,
            code: error.httpStatus ? `UPSTREAM_${error.httpStatus}` : 'UPSTREAM_ERROR',
            message: 'No se pudo procesar la solicitud de IA.'
        });
    }
});

module.exports = router;
