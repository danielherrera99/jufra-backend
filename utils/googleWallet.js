const jwt = require('jsonwebtoken');

/**
 * Generador y sincronizador de Pases de Google Wallet para JUFRA
 * Soporta GenericClass y GenericObject con código QR, geofencing (merchantLocations)
 * y sincronización automática vía Google Wallet REST API (PATCH).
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

/**
 * Genera el GenericObject y GenericClass para el carnet digital de un hermano JUFRA.
 */
function buildPassPayload({ usuario, fraternidad, issuerId }) {
    const classId = `${issuerId}.jufra_carnet_oficial_v1`;
    const objectId = `${issuerId}.jufra_pass_${usuario.id || usuario._id}`.replace(/[^a-zA-Z0-9_\-\.]/g, '_');
    const sedeCoords = resolveCoordenadas(fraternidad);

    const genericClass = {
        id: classId
    };

    const qrData = JSON.stringify({
        id: usuario.id || usuario._id,
        nombre: usuario.nombreCompleto || `${usuario.nombre} ${usuario.apellido}`,
        username: usuario.username
    });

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
        textModulesData: [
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
            }
        ],
        linksModuleData: {
            uris: [
                {
                    uri: 'https://jufrapomalca.vercel.app',
                    description: 'Portal Web Oficial JUFRA'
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
        merchantLocations: [
            {
                latitude: sedeCoords.lat,
                longitude: sedeCoords.lng
            }
        ]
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
 * Permite actualizar coordenadas, etapa, cargo o parroquia sin que el usuario tenga que borrar el carnet.
 */
async function syncGoogleWalletObject({ usuario, fraternidad }) {
    const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
    const clientEmail = process.env.GOOGLE_WALLET_CLIENT_EMAIL;
    const privateKey = normalizePrivateKey(process.env.GOOGLE_WALLET_PRIVATE_KEY);

    if (!issuerId || !clientEmail || !privateKey || !usuario) {
        return { synced: false, reason: 'missing_config' };
    }

    try {
        const { genericObject } = buildPassPayload({ usuario, fraternidad, issuerId });
        const accessToken = await getGoogleAccessToken({ clientEmail, privateKey });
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
 * Obtiene la URL oficial para guardar el carnet en Google Wallet
 */
function generateGoogleWalletSaveUrl({ usuario, fraternidad }) {
    const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
    const clientEmail = process.env.GOOGLE_WALLET_CLIENT_EMAIL;
    const privateKey = normalizePrivateKey(process.env.GOOGLE_WALLET_PRIVATE_KEY);

    if (!issuerId || !clientEmail || !privateKey) {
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
        const { genericClass, genericObject } = buildPassPayload({ usuario, fraternidad, issuerId });

        const claims = {
            iss: clientEmail,
            aud: 'google',
            typ: 'savetowallet',
            iat: Math.floor(Date.now() / 1000),
            payload: {
                genericClasses: [genericClass],
                genericObjects: [genericObject]
            }
        };

        const token = jwt.sign(claims, privateKey, { algorithm: 'RS256' });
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

module.exports = {
    generateGoogleWalletSaveUrl,
    syncGoogleWalletObject,
    buildPassPayload,
    resolveEtapaPass
};
