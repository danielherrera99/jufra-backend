const jwt = require('jsonwebtoken');

/**
 * Generador y sincronizador de Pases de Google Wallet para JUFRA
 * - Generic Pass (Carnet Oficial): QR, hasta 10 ubicaciones geofenced, asistencias, enlaces y push (addMessage).
 * - Event Ticket Pass: Entradas digitales para retiros, misas y encuentros nacionales/zonales.
 */

const COORDENADAS_SEDES = {
    pomalca: { lat: -6.769728, lng: -79.773052, label: 'Parroquia María del Perpetuo Socorro - Pomalca' },
    piura: { lat: -5.1945, lng: -80.6328, label: 'Sede JUFRA Piura' },
    cusco: { lat: -13.5167, lng: -71.9789, label: 'Sede JUFRA Cusco' },
    trujillo: { lat: -8.1118, lng: -79.0287, label: 'Sede JUFRA Trujillo' },
    lima: { lat: -12.0464, lng: -77.0428, label: 'Convento San Francisco - Lima' }
};

function normalizePrivateKey(rawKey) {
    if (!rawKey) return '';
    let key = String(rawKey);
    if (key.startsWith('"') && key.endsWith('"')) {
        key = key.slice(1, -1);
    }
    if (key.includes('\\n')) {
        key = key.replace(/\\n/g, '\n');
    }
    return key;
}

function getWalletCredentials() {
    const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
    const clientEmail = process.env.GOOGLE_WALLET_CLIENT_EMAIL;
    const privateKey = normalizePrivateKey(process.env.GOOGLE_WALLET_PRIVATE_KEY);
    if (!issuerId || !clientEmail || !privateKey) return null;
    return { issuerId, clientEmail, privateKey };
}

function resolveCoordenadas(fraternidad) {
    if (fraternidad?.latitud && fraternidad?.longitud) {
        return {
            lat: parseFloat(fraternidad.latitud),
            lng: parseFloat(fraternidad.longitud),
            label: fraternidad.parroquia || fraternidad.nombre
        };
    }
    const nombre = (fraternidad?.nombre || '').toLowerCase();
    for (const [key, coords] of Object.entries(COORDENADAS_SEDES)) {
        if (nombre.includes(key)) return coords;
    }
    return COORDENADAS_SEDES.pomalca;
}

function resolveEtapaPass(usuario) {
    if (!usuario) return 'JUFRA';
    const raw = String(usuario.etapaFormacion || usuario.etapa_formacion || '').toLowerCase().trim();
    if (raw.includes('prome')) return 'PROMESADO';
    if (raw.includes('formaci')) return 'EN FORMACIÓN';
    if (raw.includes('inici')) return 'INICIADO';

    if (usuario.fechaPromesa || usuario.fecha_promesa) return 'PROMESADO';

    const cargo = String(usuario.cargo || '').toLowerCase().trim();
    if (['coordinador', 'vice-coordinador', 'secretario', 'tesorero', 'formador'].includes(cargo)) {
        return 'PROMESADO';
    }
    if (cargo === 'animador') return 'EN FORMACIÓN';

    const rol = String(usuario.rol || '').toLowerCase().trim();
    if (['admin', 'consejo', 'superadmin', 'admin_nacional'].includes(rol)) {
        return 'PROMESADO';
    }

    const fechaIngreso = usuario.fechaIngreso || usuario.fecha_ingreso || usuario.createdAt || usuario.created_at;
    if (fechaIngreso) {
        const dIngreso = new Date(fechaIngreso);
        if (!Number.isNaN(dIngreso.getTime())) {
            const meses = (Date.now() - dIngreso.getTime()) / (1000 * 60 * 60 * 24 * 30.44);
            if (meses >= 24) return 'PROMESADO';
            if (meses >= 9) return 'EN FORMACIÓN';
            if (meses >= 3) return 'INICIADO';
        }
    }

    return 'ASPIRANTE';
}

function buildMerchantLocations(fraternidad, upcomingEvents = []) {
    const sedeCoords = resolveCoordenadas(fraternidad);
    const locations = [{ latitude: sedeCoords.lat, longitude: sedeCoords.lng }];

    const isNearExisting = (lat, lng) =>
        locations.some(
            (loc) => Math.abs(loc.latitude - lat) < 0.0005 && Math.abs(loc.longitude - lng) < 0.0005
        );

    for (const ev of Array.isArray(upcomingEvents) ? upcomingEvents : []) {
        if (locations.length >= 10) break; // Límite oficial de Google Wallet API: máx. 10
        const lat = parseFloat(ev?.ubicacion?.lat ?? ev?.latitud);
        const lng = parseFloat(ev?.ubicacion?.lng ?? ev?.longitud);
        if (!Number.isNaN(lat) && !Number.isNaN(lng) && !isNearExisting(lat, lng)) {
            locations.push({ latitude: lat, longitude: lng });
        }
    }

    return locations;
}

function extractIsoDatePart(raw) {
    if (!raw) return null;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
        return raw.toISOString().split('T')[0];
    }
    const str = String(raw).trim();
    const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
        return `${match[1]}-${match[2]}-${match[3]}`;
    }
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
        return parsed.toISOString().split('T')[0];
    }
    return null;
}

function formatShortDate(raw) {
    const isoDate = extractIsoDatePart(raw);
    if (!isoDate) return '';
    const [, , monthStr, dayStr] = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/) || [];
    if (!monthStr || !dayStr) return '';
    const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    const mIdx = parseInt(monthStr, 10) - 1;
    return `${dayStr} ${months[mIdx] || monthStr}`;
}

/**
 * Genera el GenericObject y GenericClass para el carnet digital de un hermano JUFRA.
 */
function buildPassPayload({ usuario, fraternidad, issuerId, upcomingEvents = [], attendanceCount = 0 }) {
    const classId = `${issuerId}.jufra_carnet_oficial_v1`;
    const objectId = `${issuerId}.jufra_pass_${usuario.id || usuario._id}`.replace(/[^a-zA-Z0-9_\-\.]/g, '_');

    const genericClass = {
        id: classId
    };

    const qrData = JSON.stringify({
        id: usuario.id || usuario._id,
        nombre: usuario.nombreCompleto || `${usuario.nombre} ${usuario.apellido}`,
        username: usuario.username
    });

    const textModulesData = [
        {
            id: 'cargo',
            header: 'CARGO',
            body: usuario.cargo && usuario.cargo !== 'ninguno' ? usuario.cargo.toUpperCase().replace('_', ' ') : 'HERMANO DE BASE'
        },
        {
            id: 'etapa',
            header: 'ETAPA FORMATIVA',
            body: resolveEtapaPass(usuario)
        },
        {
            id: 'parroquia',
            header: 'PARROQUIA / TEMPLO',
            body: fraternidad?.parroquia || fraternidad?.direccion || 'Parroquia María del Perpetuo Socorro'
        },
        {
            id: 'reunion',
            header: 'HORARIO REUNIÓN',
            body: fraternidad?.horarioReunion || fraternidad?.horario_reunion || 'Sábados'
        },
        {
            id: 'asistencias',
            header: 'ASISTENCIAS REGISTRADAS',
            body: `${attendanceCount} ${attendanceCount === 1 ? 'encuentro' : 'encuentros'}`
        }
    ];

    const nextEvent = Array.isArray(upcomingEvents) && upcomingEvents.length > 0 ? upcomingEvents[0] : null;
    if (nextEvent) {
        const fStr = formatShortDate(nextEvent.fecha);
        textModulesData.push({
            id: 'proximo_encuentro',
            header: 'PRÓXIMO ENCUENTRO',
            body: [nextEvent.titulo, fStr].filter(Boolean).join(' · ')
        });
    }

    const genericObject = {
        id: objectId,
        classId: classId,
        state: 'ACTIVE',
        logo: {
            sourceUri: {
                uri: 'https://jufrapomalca.vercel.app/logo_jufra.png'
            },
            contentDescription: {
                defaultValue: {
                    language: 'es-419',
                    value: 'TAU Franciscana - JUFRA'
                }
            }
        },
        cardTitle: {
            defaultValue: {
                language: 'es-419',
                value: 'JUVENTUD FRANCISCANA'
            }
        },
        subheader: {
            defaultValue: {
                language: 'es-419',
                value: fraternidad?.nombre || 'JUFRA Pomalca'
            }
        },
        header: {
            defaultValue: {
                language: 'es-419',
                value: `${usuario.nombre || ''} ${usuario.apellido || ''}`.trim()
            }
        },
        hexBackgroundColor: '#451a03',
        barcode: {
            type: 'QR_CODE',
            value: qrData,
            alternateText: usuario.username || 'JUFRA PERÚ'
        },
        textModulesData,
        linksModuleData: {
            uris: [
                {
                    uri: 'https://jufrapomalca.vercel.app',
                    description: 'Portal Web Oficial JUFRA'
                },
                {
                    uri: 'https://jufrapomalca.vercel.app/dashboard/eventos',
                    description: 'Calendario de Eventos'
                },
                {
                    uri: 'https://jufrapomalca.vercel.app/dashboard/cantos',
                    description: 'Cancionero Fraterno'
                }
            ]
        },
        messages: [
            {
                header: 'Paz y Bien',
                body: 'Bienvenido(a) a tu carnet digital oficial de la Juventud Franciscana del Perú. ¡Que el Señor te bendiga y te guarde!',
                id: 'bienvenida_jufra'
            }
        ],
        merchantLocations: buildMerchantLocations(fraternidad, upcomingEvents)
    };

    return { genericClass, genericObject };
}

/**
 * Solicita un token OAuth2 usando la Service Account para llamar a Google Wallet REST API.
 */
async function getGoogleAccessToken({ clientEmail, privateKey }) {
    const now = Math.floor(Date.now() / 1000);
    const assertion = jwt.sign(
        {
            iss: clientEmail,
            scope: 'https://www.googleapis.com/auth/wallet_object.issuer',
            aud: 'https://oauth2.googleapis.com/token',
            iat: now,
            exp: now + 3600
        },
        privateKey,
        { algorithm: 'RS256' }
    );

    const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
    });

    const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
    });

    const data = await resp.json();
    if (!resp.ok || !data.access_token) {
        throw new Error(data.error_description || data.error || 'No se pudo obtener access_token de Google OAuth2');
    }
    return data.access_token;
}

/**
 * Actualiza (PATCH) un GenericObject ya emitido en Google Wallet si existe en el servidor de Google.
 */
async function syncGoogleWalletObject({ usuario, fraternidad, upcomingEvents = [], attendanceCount = 0 }) {
    const creds = getWalletCredentials();
    if (!creds || !usuario) {
        return { synced: false, reason: 'missing_config' };
    }

    try {
        const { genericObject } = buildPassPayload({
            usuario,
            fraternidad,
            issuerId: creds.issuerId,
            upcomingEvents,
            attendanceCount
        });
        const accessToken = await getGoogleAccessToken(creds);
        const url = `https://walletobjects.googleapis.com/walletobjects/v1/genericObject/${encodeURIComponent(genericObject.id)}`;

        const resp = await fetch(url, {
            method: 'PATCH',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(genericObject)
        });

        if (resp.status === 404) {
            return { synced: false, status: 404, notCreatedYet: true, objectId: genericObject.id };
        }

        if (!resp.ok) {
            const errBody = await resp.text().catch(() => '');
            console.warn('⚠️ Google Wallet PATCH falló:', resp.status, errBody);
            return { synced: false, status: resp.status, error: errBody };
        }

        const updatedObj = await resp.json();
        return {
            synced: true,
            status: resp.status,
            objectId: updatedObj.id,
            merchantLocations: updatedObj.merchantLocations
        };
    } catch (err) {
        console.warn('⚠️ Error sincronizando Google Wallet Object:', err.message);
        return { synced: false, error: err.message };
    }
}

/**
 * Envía un mensaje push (TEXT_AND_NOTIFY) directo al carnet en Google Wallet de un usuario.
 */
async function sendWalletMessageWithToken({ accessToken, issuerId, usuario, header, body, notify = true, messageId }) {
    const objectId = `${issuerId}.jufra_pass_${usuario.id || usuario._id}`.replace(/[^a-zA-Z0-9_\-\.]/g, '_');
    const url = `https://walletobjects.googleapis.com/walletobjects/v1/genericObject/${encodeURIComponent(objectId)}/addMessage`;

    const resp = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            message: {
                id: messageId || `msg_${Date.now()}`,
                header: String(header || 'Aviso JUFRA').slice(0, 120),
                body: String(body || '').slice(0, 500),
                messageType: notify ? 'TEXT_AND_NOTIFY' : 'TEXT'
            }
        })
    });

    if (resp.status === 404) {
        return { sent: false, notFound: true, objectId };
    }
    if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        return { sent: false, status: resp.status, error: errBody, objectId };
    }
    return { sent: true, status: resp.status, objectId };
}

async function pushWalletMessage({ usuario, header, body, notify = true }) {
    const creds = getWalletCredentials();
    if (!creds || !usuario) return { sent: false, reason: 'missing_config' };
    try {
        const accessToken = await getGoogleAccessToken(creds);
        return await sendWalletMessageWithToken({
            accessToken,
            issuerId: creds.issuerId,
            usuario,
            header,
            body,
            notify
        });
    } catch (err) {
        return { sent: false, error: err.message };
    }
}

async function broadcastWalletMessage({ usuarios = [], header, body, notify = true }) {
    const creds = getWalletCredentials();
    if (!creds || !Array.isArray(usuarios) || usuarios.length === 0) {
        return { sent: 0, skipped: 0, failed: 0, reason: 'missing_config_or_users' };
    }

    try {
        const accessToken = await getGoogleAccessToken(creds);
        const msgId = `msg_${Date.now()}`;
        let sent = 0;
        let skipped = 0;
        let failed = 0;

        for (let i = 0; i < usuarios.length; i += 10) {
            const batch = usuarios.slice(i, i + 10);
            const results = await Promise.allSettled(
                batch.map((u) =>
                    sendWalletMessageWithToken({
                        accessToken,
                        issuerId: creds.issuerId,
                        usuario: u,
                        header,
                        body,
                        notify,
                        messageId: msgId
                    })
                )
            );
            for (const r of results) {
                if (r.status === 'fulfilled' && r.value.sent) sent++;
                else if (r.status === 'fulfilled' && r.value.notFound) skipped++;
                else failed++;
            }
        }

        return { sent, skipped, failed };
    } catch (err) {
        console.warn('⚠️ Error en broadcast Google Wallet:', err.message);
        return { sent: 0, skipped: 0, failed: usuarios.length, error: err.message };
    }
}

/**
 * Obtiene la URL oficial para guardar el carnet en Google Wallet
 */
function generateGoogleWalletSaveUrl({ usuario, fraternidad, upcomingEvents = [], attendanceCount = 0 }) {
    const creds = getWalletCredentials();

    if (!creds) {
        return {
            isConfigured: false,
            message: 'Credenciales de Google Wallet no configuradas aún en el servidor.',
            passPreview: {
                titulo: 'JUVENTUD FRANCISCANA DEL PERÚ',
                nombre: `${usuario.nombre || ''} ${usuario.apellido || ''}`.trim(),
                fraternidad: fraternidad?.nombre || 'JUFRA Pomalca',
                cargo: usuario.cargo || 'Hermano(a)',
                etapa: resolveEtapaPass(usuario),
                sede: fraternidad?.parroquia || 'Parroquia María del Perpetuo Socorro',
                color: '#451a03',
                qrData: JSON.stringify({
                    id: usuario.id || usuario._id,
                    nombre: `${usuario.nombre} ${usuario.apellido}`,
                    username: usuario.username
                })
            }
        };
    }

    try {
        const { genericClass, genericObject } = buildPassPayload({
            usuario,
            fraternidad,
            issuerId: creds.issuerId,
            upcomingEvents,
            attendanceCount
        });

        const claims = {
            iss: creds.clientEmail,
            aud: 'google',
            typ: 'savetowallet',
            iat: Math.floor(Date.now() / 1000),
            payload: {
                genericClasses: [genericClass],
                genericObjects: [genericObject]
            }
        };

        const token = jwt.sign(claims, creds.privateKey, { algorithm: 'RS256' });
        const saveUrl = `https://pay.google.com/gp/v/save/${token}`;

        return {
            isConfigured: true,
            saveUrl,
            token
        };
    } catch (err) {
        console.error('⚠️ Error al firmar JWT de Google Wallet:', err.message);
        return {
            isConfigured: false,
            error: err.message,
            passPreview: {
                titulo: 'JUVENTUD FRANCISCANA DEL PERÚ',
                nombre: `${usuario.nombre || ''} ${usuario.apellido || ''}`.trim(),
                fraternidad: fraternidad?.nombre || 'JUFRA Pomalca',
                cargo: usuario.cargo || 'Hermano(a)',
                etapa: resolveEtapaPass(usuario)
            }
        };
    }
}

/**
 * Genera una entrada oficial de Google Wallet (EventTicket) para un Evento/Retiro.
 */
function generateEventTicketSaveUrl({ evento, usuario, fraternidad }) {
    const creds = getWalletCredentials();
    if (!creds || !evento || !usuario) {
        return {
            isConfigured: false,
            message: 'Credenciales de Google Wallet no configuradas en el servidor.'
        };
    }

    try {
        const eventoIdClean = String(evento.id || evento._id).replace(/[^a-zA-Z0-9_\-\.]/g, '_');
        const userIdClean = String(usuario.id || usuario._id).replace(/[^a-zA-Z0-9_\-\.]/g, '_');
        const classId = `${creds.issuerId}.jufra_evento_${eventoIdClean}`;
        const objectId = `${creds.issuerId}.jufra_ticket_${eventoIdClean}_${userIdClean}`;

        const dateStr = extractIsoDatePart(evento.fecha) || new Date().toISOString().split('T')[0];
        const rawHora = String(evento.hora || '').trim();
        const horaMatch = rawHora.match(/(\d{1,2}):(\d{2})(?:\s*(am|pm))?/i);
        let hhNum = horaMatch ? parseInt(horaMatch[1], 10) : 9;
        let mmNum = horaMatch ? parseInt(horaMatch[2], 10) : 0;
        if (horaMatch?.[3]) {
            const meridiem = horaMatch[3].toLowerCase();
            if (meridiem === 'pm' && hhNum < 12) hhNum += 12;
            if (meridiem === 'am' && hhNum === 12) hhNum = 0;
        }
        if (Number.isNaN(hhNum) || hhNum < 0 || hhNum > 23) hhNum = 9;
        if (Number.isNaN(mmNum) || mmNum < 0 || mmNum > 59) mmNum = 0;
        const hh = String(hhNum).padStart(2, '0');
        const mm = String(mmNum).padStart(2, '0');
        const startIso = `${dateStr}T${hh}:${mm}:00-05:00`;

        const lat = parseFloat(evento?.ubicacion?.lat ?? evento?.latitud);
        const lng = parseFloat(evento?.ubicacion?.lng ?? evento?.longitud);
        const hasCoords = !Number.isNaN(lat) && !Number.isNaN(lng);

        const eventTicketClass = {
            id: classId,
            issuerName: fraternidad?.nombre || 'Juventud Franciscana del Perú',
            eventName: {
                defaultValue: {
                    language: 'es-419',
                    value: String(evento.titulo || 'Encuentro JUFRA')
                }
            },
            dateTime: {
                start: startIso
            },
            venue: {
                name: {
                    defaultValue: {
                        language: 'es-419',
                        value: String(evento.lugar || fraternidad?.parroquia || 'Sede Fraterna JUFRA')
                    }
                },
                address: {
                    defaultValue: {
                        language: 'es-419',
                        value: fraternidad?.departamento ? `${fraternidad.departamento}, Perú` : 'Perú'
                    }
                }
            },
            logo: {
                sourceUri: {
                    uri: 'https://jufrapomalca.vercel.app/logo_jufra.png'
                },
                contentDescription: {
                    defaultValue: {
                        language: 'es-419',
                        value: 'JUFRA Perú'
                    }
                }
            },
            hexBackgroundColor: '#451a03',
            reviewStatus: 'UNDER_REVIEW',
            ...(hasCoords ? { locations: [{ latitude: lat, longitude: lng }] } : {})
        };

        const nombreCompleto = `${usuario.nombre || ''} ${usuario.apellido || ''}`.trim();
        const eventTicketObject = {
            id: objectId,
            classId: classId,
            state: 'ACTIVE',
            ticketHolderName: nombreCompleto || usuario.username,
            ticketNumber: `JUFRA-${userIdClean.slice(-6).toUpperCase()}`,
            ticketType: {
                defaultValue: {
                    language: 'es-419',
                    value: String(evento.tipo || 'Encuentro').toUpperCase()
                }
            },
            barcode: {
                type: 'QR_CODE',
                value: JSON.stringify({
                    tipo: 'evento_checkin',
                    eventoId: evento.id || evento._id,
                    usuarioId: usuario.id || usuario._id,
                    nombre: nombreCompleto
                }),
                alternateText: usuario.username || 'JUFRA PERÚ'
            },
            ...(hasCoords ? { locations: [{ latitude: lat, longitude: lng }] } : {})
        };

        const claims = {
            iss: creds.clientEmail,
            aud: 'google',
            typ: 'savetowallet',
            iat: Math.floor(Date.now() / 1000),
            payload: {
                eventTicketClasses: [eventTicketClass],
                eventTicketObjects: [eventTicketObject]
            }
        };

        const token = jwt.sign(claims, creds.privateKey, { algorithm: 'RS256' });
        return {
            isConfigured: true,
            saveUrl: `https://pay.google.com/gp/v/save/${token}`,
            token
        };
    } catch (err) {
        console.error('⚠️ Error al generar EventTicket de Google Wallet:', err.message);
        return {
            isConfigured: false,
            error: err.message
        };
    }
}

module.exports = {
    generateGoogleWalletSaveUrl,
    syncGoogleWalletObject,
    pushWalletMessage,
    broadcastWalletMessage,
    generateEventTicketSaveUrl,
    buildPassPayload,
    resolveEtapaPass
};
