const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');
const Usuario = require('../models/Usuario');
const Fraternidad = require('../models/Fraternidad');
const { generarToken } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/security');
const QRCode = require('qrcode');

const loginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 15,
    keyPrefix: 'auth-login',
    message: 'Demasiados intentos de inicio de sesión. Espera 15 minutos e intenta nuevamente.'
});

const registerLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    keyPrefix: 'auth-registro',
    message: 'Se alcanzó el límite temporal de registros desde esta red. Intenta más tarde.'
});

const recoverRequestLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 6,
    keyPrefix: 'auth-recover',
    message: 'Has solicitado demasiados códigos de recuperación. Espera 15 minutos.'
});

const otpVerifyLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 12,
    keyPrefix: 'auth-otp-verify',
    message: 'Demasiados intentos de verificación de código. Espera unos minutos.'
});
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');

// Configurar Cloudinary con variables de entorno
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Configurar almacenamiento de fotos de perfil en Cloudinary
const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: 'jufra_perfiles', // Carpeta en Cloudinary
    allowed_formats: ['jpg', 'png', 'jpeg'],
    public_id: (req, file) => `perfil-${req.usuario._id}-${Date.now()}`,
  },
});

const fileFilter = (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
        cb(null, true);
    } else {
        cb(new Error('Formato de archivo no soportado. Solo imágenes.'), false);
    }
};

const upload = multer({
    storage: storage,
    limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
    fileFilter: fileFilter
});

// @route   POST /api/auth/foto
// @desc    Subir foto de perfil
// @access  Private
router.post('/foto', require('../middleware/auth').proteger, upload.single('foto'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: 'Por favor sube una imagen'
            });
        }

        // En Cloudinary, la URL segura viene en req.file.path
        const archivoUrl = req.file.path;

        const usuario = await Usuario.findById(req.usuario._id);
        if (!usuario) {
            return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
        }

        usuario.foto = archivoUrl;
        await usuario.save();

        res.status(200).json({
            success: true,
            message: 'Foto de perfil actualizada correctamente',
            foto: archivoUrl
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al subir foto de perfil',
            error: error.message
        });
    }
});

// @route   POST /api/auth/registro
// @desc    Registrar nuevo usuario (con autocompletado y vínculo a historial_hermanos por DNI)
// @access  Public
router.post('/registro', registerLimiter, [
    body('username').notEmpty().withMessage('El usuario es requerido'),
    body('password').isLength({ min: 6 }).withMessage('La contraseña debe tener al menos 6 caracteres')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                success: false,
                message: errors.array()[0].msg
            });
        }

        const db = require('../db');
        const HistorialHermano = require('../models/HistorialHermano');
        const {
            cleanDni,
            joinApellidos,
            splitApellidos,
            sanitizeDateField
        } = require('../utils/syncHermanoUsuario');

        const {
            dni,
            nombre,
            nombres,
            apellido,
            apellidoPaterno,
            apellidoMaterno,
            username,
            email,
            password,
            telefono,
            fechaNacimiento,
            contactoEmergencia,
            nombreContactoEmergencia
        } = req.body;

        const cleanUsername = String(username).trim();
        const dniLimpio = dni ? cleanDni(dni) : '';

        // Buscar ficha en historial_hermanos si envió DNI
        let existingHist = null;
        if (dniLimpio) {
            existingHist = await db('historial_hermanos').where('dni', dniLimpio).first();
            if (existingHist) {
                const cuentaExistente = await db('usuarios').where('persona_id', existingHist.id).first();
                if (cuentaExistente) {
                    return res.status(400).json({
                        success: false,
                        message: 'Este DNI ya tiene una cuenta registrada en el sistema.'
                    });
                }
            }
        }

        // Resolver datos finales (priorizando ficha maestra si existe)
        const finalNombre = String(existingHist?.nombres || nombres || nombre || '').trim();
        let finalPaterno = String(existingHist?.apellido_paterno || apellidoPaterno || '').trim();
        let finalMaterno = String(existingHist?.apellido_materno ?? apellidoMaterno ?? '').trim();

        if (!finalPaterno && apellido) {
            const split = splitApellidos(apellido);
            finalPaterno = split.apellidoPaterno;
            if (!finalMaterno) finalMaterno = split.apellidoMaterno;
        }

        const finalApellido = joinApellidos(finalPaterno, finalMaterno) || String(apellido || '').trim();
        if (!finalNombre || !finalApellido) {
            return res.status(400).json({
                success: false,
                message: 'El nombre y los apellidos son requeridos.'
            });
        }

        const rawEmail = email && String(email).trim() !== '' ? String(email).trim() : (existingHist?.email || '');
        const finalEmail = rawEmail ? String(rawEmail).trim().toLowerCase() : undefined;
        const finalTelefono = (telefono && String(telefono).trim()) || existingHist?.telefono || '';
        const finalFechaNac = sanitizeDateField(fechaNacimiento) || sanitizeDateField(existingHist?.fecha_nacimiento) || null;

        // Verificar si username o email ya existen en usuarios
        const existingUserByUsername = await db('usuarios')
            .whereRaw('LOWER(username) = ?', [cleanUsername.toLowerCase()])
            .first();
        if (existingUserByUsername) {
            return res.status(400).json({
                success: false,
                message: 'El nombre de usuario ya está en uso'
            });
        }

        if (finalEmail) {
            const existingUserByEmail = await db('usuarios')
                .whereRaw('LOWER(email) = ?', [finalEmail])
                .first();
            if (existingUserByEmail) {
                return res.status(400).json({
                    success: false,
                    message: 'El correo electrónico ya está registrado'
                });
            }
        }

        // Determinar fraternidad asignada (ficha maestra > body > Pomalca por defecto)
        let fraternidadIdToAssign = existingHist?.fraternidad_id || req.body.fraternidadId || req.body.fraternidad_id;
        if (!fraternidadIdToAssign) {
            const pomalca = await Fraternidad.findOne({ nombre: 'JUFRA POMALCA' });
            if (pomalca) fraternidadIdToAssign = pomalca._id || pomalca.id;
        }

        // Si el DNI no estaba en historial_hermanos, crear primero la ficha maestra
        let personaIdToLink = existingHist?.id || null;
        if (dniLimpio && !existingHist) {
            const createdHist = await HistorialHermano.create({
                dni: dniLimpio,
                nombres: finalNombre,
                apellidoPaterno: finalPaterno || finalApellido,
                apellidoMaterno: finalMaterno,
                email: finalEmail || null,
                telefono: finalTelefono || null,
                fechaNacimiento: finalFechaNac,
                nombreContactoEmergencia: nombreContactoEmergencia || null,
                contactoEmergencia: contactoEmergencia || null,
                fraternidadId: fraternidadIdToAssign,
                etapaActual: 'aspirante',
                estadoActual: 'activo',
                origenRegistro: 'autoregistro'
            });
            personaIdToLink = createdHist.id;
        } else if (existingHist) {
            // Actualizar correo/teléfono en la ficha maestra si el usuario los completó o actualizó
            const histUpdates = { updated_at: new Date() };
            if (finalEmail && finalEmail !== (existingHist.email || '').toLowerCase()) histUpdates.email = finalEmail;
            if (finalTelefono && finalTelefono !== existingHist.telefono) histUpdates.telefono = finalTelefono;
            if (Object.keys(histUpdates).length > 1) {
                await db('historial_hermanos').where('id', existingHist.id).update(histUpdates);
            }
        }

        // Crear usuario vinculado con activo: false (espera aprobación del Consejo)
        const usuario = await Usuario.create({
            nombre: finalNombre,
            apellido: finalApellido,
            dni: dniLimpio || undefined,
            personaId: personaIdToLink || undefined,
            username: cleanUsername,
            email: finalEmail || undefined,
            password,
            telefono: finalTelefono,
            fechaNacimiento: finalFechaNac,
            fechaIngreso: existingHist?.fecha_ingreso || undefined,
            fechaPromesa: existingHist?.fecha_comprometido || undefined,
            etapaFormacion: existingHist?.etapa_actual || 'aspirante',
            contactoEmergencia: contactoEmergencia || existingHist?.contacto_emergencia || undefined,
            nombreContactoEmergencia: nombreContactoEmergencia || existingHist?.nombre_contacto_emergencia || undefined,
            fraternidadId: fraternidadIdToAssign,
            activo: false,
            estadoAcceso: 'pendiente'
        });

        // Generar código QR para el usuario
        const qrData = JSON.stringify({
            id: usuario._id,
            nombre: usuario.nombreCompleto,
            username: usuario.username
        });

        const qrCode = await QRCode.toDataURL(qrData);
        usuario.codigoQR = qrCode;
        await usuario.save();

        // Vincular asistencias previas tomadas en el padrón antes de tener cuenta
        if (personaIdToLink) {
            await db('asistencias')
                .where('persona_id', personaIdToLink)
                .whereNull('usuario_id')
                .update({ usuario_id: usuario._id });
        }

        const { registrarAuditoria } = require('../utils/auditoria');
        await registrarAuditoria({
            usuario,
            accion: 'SOLICITUD DE ACCESO',
            area: 'accesos',
            modulo: 'Accesos',
            descripcion: `Nueva solicitud de registro al panel de ${finalNombre} ${finalApellido}`,
            detalles: {
                username: cleanUsername,
                dni: dniLimpio || null,
                enPadron: Boolean(existingHist)
            },
            fraternidadId: fraternidadIdToAssign
        });

        res.status(201).json({
            success: true,
            message: 'Registro exitoso. Tu cuenta está pendiente de aprobación por el Consejo.',
            usuario: {
                id: usuario._id,
                nombre: usuario.nombre,
                apellido: usuario.apellido,
                username: usuario.username,
                personaId: personaIdToLink
            }
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al registrar usuario',
            error: error.message
        });
    }
});

// @route   POST /api/auth/login
// @desc    Iniciar sesión
// @access  Public
router.post('/login', loginLimiter, [
    body('username').notEmpty().withMessage('El usuario es requerido'),
    body('password').notEmpty().withMessage('La contraseña es requerida')
], async (req, res) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                success: false,
                message: errors.array()[0].msg
            });
        }

        let { username, password } = req.body;
        if (!username || !password) {
            return res.status(400).json({
                success: false,
                message: 'Usuario y contraseña son requeridos'
            });
        }

        username = String(username).trim();
        password = String(password);

        // Verificar si el usuario existe (sensible a mayúsculas/minúsculas)
        const isEmail = username.includes('@');
        let usuario = null;
        if (isEmail) {
            usuario = await Usuario.findOne({ email: username.toLowerCase() });
        } else {
            usuario = await Usuario.findOne({ username });
            if (!usuario) {
                // Fallback case-insensitive
                const db = require('../db');
                const rawUser = await db('usuarios').whereRaw('LOWER(username) = ?', [username.toLowerCase()]).first();
                if (rawUser) {
                    usuario = Usuario.fromPostgres(rawUser);
                }
            }
        }

        if (!usuario) {
            return res.status(401).json({
                success: false,
                message: 'Credenciales inválidas'
            });
        }

        // Verificar contraseña
        const passwordCorrecto = await usuario.compararPassword(password);
        if (!passwordCorrecto) {
            return res.status(401).json({
                success: false,
                message: 'Credenciales inválidas'
            });
        }

        // Verificar si el usuario está activo
        if (!usuario.activo) {
            const wasRevoked = (usuario.estadoAcceso || usuario.estado_acceso) === 'revocado';
            return res.status(401).json({
                success: false,
                message: wasRevoked
                    ? 'Tu acceso al panel ha sido revocado. Contacta al Administrador de tu fraternidad.'
                    : 'Tu cuenta está pendiente de aprobación o ha sido desactivada. Contacta al Consejo.'
            });
        }

        // Generar QR si no existe (Self-healing)
        if (!usuario.codigoQR) {
            try {
                const qrData = JSON.stringify({
                    id: usuario._id,
                    nombre: usuario.nombreCompleto || `${usuario.nombre} ${usuario.apellido}`,
                    username: usuario.username
                });
                usuario.codigoQR = await QRCode.toDataURL(qrData);
                await usuario.save();
            } catch (qrError) {
                console.error('Error generando QR en login:', qrError);
            }
        }

        // Obtener datos de la fraternidad asignada
        let fraternidadData = null;
        const fratId = usuario.fraternidadId || usuario.fraternidad_id;
        if (fratId) {
            try {
                fraternidadData = await Fraternidad.findById(fratId);
            } catch (fErr) {}
        }

        // Generar token
        const token = generarToken(usuario._id);

        const { registrarAuditoria } = require('../utils/auditoria');
        const rolDesc = usuario.rol === 'admin'
            ? 'Administrador'
            : (usuario.rol === 'superadmin' || usuario.rol === 'admin_nacional')
                ? 'Admin. Nacional'
                : usuario.rol === 'consejo'
                    ? 'Animador / Comisión'
                    : 'Hermano';
        await registrarAuditoria({
            usuario,
            accion: 'LOGIN EXITOSO',
            area: 'accesos',
            modulo: 'Accesos',
            descripcion: `Inicio de sesión seguro en el panel administrativo (Rol: ${rolDesc})`,
            fraternidadId: fratId || null
        });

        res.status(200).json({
            success: true,
            message: 'Inicio de sesión exitoso',
            token,
            usuario: {
                id: usuario._id,
                nombre: usuario.nombre,
                apellido: usuario.apellido,
                username: usuario.username,
                email: usuario.email,
                rol: usuario.rol,
                cargo: usuario.cargo,
                foto: usuario.foto,
                codigoQR: usuario.codigoQR,
                fraternidadId: fratId || null,
                fraternidadNombre: fraternidadData ? fraternidadData.nombre : null,
                fraternidadZona: fraternidadData ? fraternidadData.zona : null,
                isSuperAdmin: usuario.rol === 'superadmin' || usuario.rol === 'admin_nacional'
            }
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al iniciar sesión',
            error: error.message
        });
    }
});

// @route   GET /api/auth/perfil
// @desc    Obtener perfil del usuario autenticado
// @access  Private
router.get('/perfil', require('../middleware/auth').proteger, async (req, res) => {
    try {
        const usuario = await Usuario.findById(req.usuario._id);

        // Generar QR si no existe (Self-healing)
        if (usuario && !usuario.codigoQR) {
            try {
                const qrData = JSON.stringify({
                    id: usuario._id,
                    nombre: usuario.nombreCompleto || `${usuario.nombre} ${usuario.apellido}`,
                    username: usuario.username
                });
                usuario.codigoQR = await QRCode.toDataURL(qrData);
                await usuario.save();
            } catch (qrError) {
                console.error('Error generando QR en perfil:', qrError);
            }
        }

        res.status(200).json({
            success: true,
            usuario
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener perfil',
            error: error.message
        });
    }
});

// @route   GET /api/auth/wallet-pass
// @desc    Generar y sincronizar Pase Digital Oficial de Google Wallet (JUFRA Pass)
// @access  Private
router.get('/wallet-pass', require('../middleware/auth').proteger, async (req, res) => {
    try {
        const db = require('../db');
        const usuario = await Usuario.findById(req.usuario._id);
        if (!usuario) {
            return res.status(404).json({ success: false, message: 'Usuario no encontrado' });
        }

        let fraternidad = null;
        const fratId = usuario.fraternidadId || usuario.fraternidad_id;
        if (fratId) {
            fraternidad = await Fraternidad.findById(fratId);
        }

        // Cargar próximos eventos geolocalizados (para hasta 10 merchantLocations) y asistencias
        const hoyIso = new Date().toISOString().split('T')[0];
        let upcomingEvents = [];
        let attendanceCount = 0;

        try {
            const eventsQuery = db('eventos')
                .where('fecha', '>=', hoyIso)
                .orderBy('fecha', 'asc')
                .limit(12);

            if (fratId) {
                eventsQuery.andWhere(function () {
                    this.where('fraternidad_id', fratId).orWhere('es_nacional', true);
                });
            }

            const [evRows, attRow] = await Promise.all([
                eventsQuery,
                db('asistencias')
                    .where({ usuario_id: usuario.id, presente: true })
                    .count('id as total')
                    .first()
            ]);

            upcomingEvents = evRows || [];
            attendanceCount = parseInt(attRow?.total || 0, 10) || 0;
        } catch (metaErr) {
            console.warn('⚠️ No se pudieron cargar eventos/asistencias para Wallet:', metaErr.message);
        }

        const { generateGoogleWalletSaveUrl, syncGoogleWalletObject } = require('../utils/googleWallet');
        const [syncResult, walletResult] = await Promise.all([
            syncGoogleWalletObject({ usuario, fraternidad, upcomingEvents, attendanceCount }),
            Promise.resolve(generateGoogleWalletSaveUrl({ usuario, fraternidad, upcomingEvents, attendanceCount }))
        ]);

        res.status(200).json({
            success: true,
            synced: Boolean(syncResult?.synced),
            ...walletResult
        });
    } catch (error) {
        console.error('Error generando Google Wallet Pass:', error);
        res.status(500).json({
            success: false,
            message: 'Error al generar el pase de Google Wallet',
            error: error.message
        });
    }
});

// @route   POST /api/auth/wallet-notify
// @desc    Enviar mensaje push (TEXT_AND_NOTIFY) a carnets Google Wallet de la fraternidad
// @access  Private (Admin/Consejo/SuperAdmin)
router.post(
    '/wallet-notify',
    require('../middleware/auth').proteger,
    require('../middleware/auth').autorizarRoles('admin', 'consejo'),
    async (req, res) => {
        try {
            const { titulo, mensaje, esNacional } = req.body;
            if (!titulo || !mensaje) {
                return res.status(400).json({
                    success: false,
                    message: 'Título y mensaje son obligatorios.'
                });
            }

            const db = require('../db');
            const { isSuperAdmin, resolveTargetFraternidadId } = require('../utils/multiTenantFilter');
            const { broadcastWalletMessage } = require('../utils/googleWallet');

            const esSuper = isSuperAdmin(req.usuario);
            const targetFratId = esNacional && esSuper ? null : resolveTargetFraternidadId(req);

            let query = db('usuarios').where('activo', true).select('id', 'nombre', 'apellido');
            if (targetFratId) {
                query = query.where('fraternidad_id', targetFratId);
            }

            const usuarios = await query;
            const result = await broadcastWalletMessage({
                usuarios,
                header: String(titulo).trim(),
                body: String(mensaje).trim(),
                notify: true
            });

            try {
                await db('comunicaciones_historial').insert({
                    canal: 'wallet',
                    filtro: 'wallet',
                    asunto: String(titulo).trim(),
                    mensaje: String(mensaje).trim(),
                    destinatarios_resumen: esNacional && esSuper ? 'Carnets JUFRA todo el Perú' : `${result.sent} carnets Google Wallet`,
                    destinatarios_count: result.sent || 0,
                    fraternidad_id: esNacional && esSuper ? null : targetFratId,
                    es_nacional: Boolean(esNacional && esSuper),
                    enviado_por: req.usuario.id || req.usuario._id
                });
            } catch (histErr) {
                console.warn('No se pudo guardar en historial Wallet:', histErr.message);
            }

            res.status(200).json({
                success: true,
                message: `Aviso enviado a Google Wallet (${result.sent} tarjetas actualizadas, ${result.skipped} sin carnet guardado).`,
                ...result
            });
        } catch (error) {
            console.error('Error en /wallet-notify:', error);
            res.status(500).json({
                success: false,
                message: 'Error enviando aviso a Google Wallet',
                error: error.message
            });
        }
    }
);

// @route   PUT /api/auth/perfil
// @desc    Actualizar perfil del usuario autenticado
// @access  Private
router.put('/perfil', require('../middleware/auth').proteger, async (req, res) => {
    try {
        const camposPermitidos = [
            'nombre', 'apellido', 'telefono', 'fechaNacimiento',
            'foto', 'password',
            'contactoEmergencia', 'nombreContactoEmergencia', 'expoPushToken', 'email'
        ];

        let usuario = await Usuario.findById(req.usuario._id);

        if (!usuario) {
            return res.status(404).json({
                success: false,
                message: 'Usuario no encontrado'
            });
        }

        camposPermitidos.forEach(campo => {
            const valor = req.body[campo];
            if (valor !== undefined) {
                // Si es password, solo actualizar si tiene contenido y longitud válida
                if (campo === 'password') {
                    if (valor && valor.trim().length >= 6) {
                        usuario[campo] = valor;
                    }
                    return;
                }

                // Campos obligatorios: no permitir vacíos
                if (['nombre', 'apellido'].includes(campo) && (!valor || valor.trim() === '')) {
                    return;
                }

                // Campos opcionales: permitir vacíos (convertir a null si es fecha o string vacío)
                if (['fechaNacimiento', 'fechaIngreso', 'fechaPromesa', 'email'].includes(campo)) {
                    if (valor === '' || valor === null) {
                        // Para evitar el error E11000 en el índice sparse unique de email
                        if (campo === 'email') {
                            usuario[campo] = undefined;
                        } else {
                            usuario[campo] = null;
                        }
                    } else {
                        usuario[campo] = valor;
                    }
                } else {
                    // Otros campos (telefono, foto)
                    usuario[campo] = valor;
                }
            }
        });

        await usuario.save();

        // Sincronizar cambios hacia historial_hermanos si está vinculado
        const { syncUsuarioToHistorial } = require('../utils/syncHermanoUsuario');
        await syncUsuarioToHistorial(usuario);

        // Devolver usuario sin password
        usuario = await Usuario.findById(req.usuario._id).select('-password');

        res.status(200).json({
            success: true,
            message: 'Perfil actualizado exitosamente',
            usuario
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar perfil',
            error: error.message
        });
    }
});

// @route   POST /api/auth/recuperar-password
// @desc    Enviar código de recuperación al correo
// @access  Public
router.post('/recuperar-password', recoverRequestLimiter, async (req, res) => {
    try {
        let { usernameOrEmail } = req.body;
        if (!usernameOrEmail) {
            return res.status(400).json({ success: false, message: 'Por favor, proporciona un usuario o correo.' });
        }

        const query = usernameOrEmail.toString().trim();
        const isEmail = query.includes('@');
        let usuario = null;

        if (isEmail) {
            usuario = await Usuario.findOne({ email: query.toLowerCase() });
        } else {
            usuario = await Usuario.findOne({ username: query });
            if (!usuario) {
                const db = require('../db');
                const rawUser = await db('usuarios').whereRaw('LOWER(username) = ?', [query.toLowerCase()]).first();
                if (rawUser) {
                    usuario = Usuario.fromPostgres(rawUser);
                }
            }
        }

        // No confirmar públicamente si la cuenta existe o tiene correo registrado
        if (!usuario || !usuario.email) {
            return res.status(200).json({
                success: true,
                message: 'Si la cuenta existe y tiene un correo registrado, enviaremos el código de seguridad en unos momentos.'
            });
        }

        // Generar código de 6 dígitos
        const crypto = require('crypto');
        const resetCode = crypto.randomInt(100000, 999999).toString();

        // Hashear el código antes de guardarlo por seguridad
        const bcrypt = require('bcryptjs');
        const salt = await bcrypt.genSalt(10);
        usuario.resetPasswordCode = await bcrypt.hash(resetCode.toString(), salt);
        usuario.resetPasswordExpire = new Date(Date.now() + 15 * 60 * 1000); // 15 minutos
        usuario.resetPasswordAttempts = 0;

        await usuario.save({ validateBeforeSave: false });

        const nombreDestinatario = String(usuario.nombre || 'Hermano')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        const logoUrl = `${(process.env.FRONTEND_URL || 'https://jufrapomalca.vercel.app').replace(/\/+$/, '')}/logo_jufra.png`;
        const whatsappHelpUrl = `https://wa.me/51981574685?text=${encodeURIComponent('¡Paz y bien! Tengo problemas para recuperar mi contraseña en el Portal Fraterno de JUFRA Pomalca, ¿me pueden ayudar?')}`;
        const currentYear = new Date().getFullYear();

        const mensajeHtml = `
<!DOCTYPE html>
<html lang="es" xml:lang="es" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Language" content="es" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>Código de recuperación - JUFRA Pomalca</title>
  <style>
    @media (prefers-color-scheme: dark) {
      .email-bg { background-color: #140E0B !important; }
      .email-card { background-color: #211814 !important; border-color: #3B2C24 !important; }
      .email-title { color: #FAF5EF !important; }
      .email-body { color: #D8C9BC !important; }
      .email-muted { color: #A89688 !important; }
      .email-code-box { background-color: #2B1F18 !important; border-color: #7C3A16 !important; }
      .email-code { color: #FDBA74 !important; }
      .email-notice { background-color: #281C15 !important; }
      .email-footer { background-color: #1A120E !important; border-top-color: #33251D !important; }
      .email-wa-btn { background-color: #14291D !important; border-color: #1F5135 !important; color: #86EFAC !important; }
    }
    @media only screen and (max-width: 600px) {
      .email-pad { padding: 24px 20px !important; }
      .email-header-pad { padding: 28px 20px 24px !important; }
      .email-code { font-size: 28px !important; letter-spacing: 8px !important; padding-left: 8px !important; }
    }
  </style>
</head>
<body class="email-bg" style="margin:0; padding:0; background-color:#F4EEE7; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing:antialiased;">
  <div style="display:none; font-size:1px; color:#F4EEE7; line-height:1px; max-height:0; max-width:0; opacity:0; overflow:hidden; mso-hide:all;">
    Tu código de seguridad de JUFRA Pomalca vence en 15 minutos. No lo compartas con nadie.
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-bg" style="width:100%; background-color:#F4EEE7;">
    <tr>
      <td align="center" style="padding:36px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-card" style="max-width:540px; width:100%; margin:0 auto; background-color:#FFFFFF; border:1px solid #E7DDD2; border-radius:16px; overflow:hidden; box-shadow:0 12px 32px -18px rgba(28,18,12,0.22);">

          <tr>
            <td style="height:4px; line-height:4px; font-size:4px; background-color:#C2410C;">&nbsp;</td>
          </tr>

          <tr>
            <td align="center" class="email-header-pad" style="background-color:#1A100B; padding:32px 28px 26px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;">
                <tr>
                  <td align="center" style="width:56px; height:56px; background-color:#FFFFFF; border-radius:14px; padding:6px;">
                    <img src="${logoUrl}" width="44" height="44" alt="Escudo JUFRA Pomalca" style="display:block; width:44px; height:44px; object-fit:contain; border:0;" />
                  </td>
                </tr>
              </table>
              <h1 style="margin:14px 0 4px; font-size:20px; line-height:1.25; font-weight:800; color:#FFFFFF; letter-spacing:-0.01em;">
                JUFRA Pomalca
              </h1>
              <p style="margin:0; font-size:11px; line-height:1.4; font-weight:700; color:#F59E0B; letter-spacing:0.14em; text-transform:uppercase;">
                Juventud Franciscana del Perú
              </p>
            </td>
          </tr>

          <tr>
            <td class="email-pad" style="padding:32px 34px 28px;">
              <h2 class="email-title" style="margin:0 0 12px; font-size:21px; line-height:1.3; font-weight:800; color:#1C120C; letter-spacing:-0.015em;">
                Restablece tu contraseña
              </h2>
              <p class="email-body" style="margin:0 0 10px; font-size:14.5px; line-height:1.6; color:#4A392F;">
                ¡Paz y bien, <strong class="email-title" style="color:#1C120C;">${nombreDestinatario}</strong>!
              </p>
              <p class="email-body" style="margin:0 0 24px; font-size:14px; line-height:1.6; color:#4A392F;">
                Recibimos una solicitud para recuperar el acceso a tu cuenta en el Portal Fraterno. Ingresa el siguiente código de 6 dígitos para crear una nueva contraseña:
              </p>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-code-box" style="width:100%; background-color:#FFF9F2; border:1px solid #E8C5A2; border-radius:12px;">
                <tr>
                  <td align="center" style="padding:22px 16px;">
                    <p class="email-muted" style="margin:0 0 10px; font-size:11px; line-height:1.2; font-weight:700; letter-spacing:0.14em; text-transform:uppercase; color:#7C6557;">
                      Tu código de verificación
                    </p>
                    <p class="email-code" style="margin:0; font-family:'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, Courier, monospace; font-size:34px; line-height:1.15; font-weight:800; letter-spacing:10px; padding-left:10px; color:#9A3412; user-select:all; -webkit-user-select:all;">
                      ${resetCode}
                    </p>
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; margin-top:20px;">
                <tr>
                  <td class="email-notice" style="background-color:#FAF6F0; border-left:3px solid #C2410C; border-radius:6px; padding:12px 14px;">
                    <p class="email-body" style="margin:0; font-size:12.5px; line-height:1.5; color:#4A392F;">
                      <strong class="email-title" style="color:#1C120C;">Válido por 15 minutos.</strong> Este código es personal y de un solo uso; por seguridad, no lo compartas con nadie.
                    </p>
                  </td>
                </tr>
              </table>

              <p class="email-muted" style="margin:20px 0 0; font-size:12.5px; line-height:1.6; color:#7C6557;">
                Si no solicitaste este cambio, puedes ignorar este mensaje con tranquilidad: tu contraseña actual no será modificada.
              </p>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; margin-top:22px; border-top:1px solid #EDE4DA;">
                <tr>
                  <td align="center" style="padding-top:18px;">
                    <p class="email-muted" style="margin:0 0 10px; font-size:12px; line-height:1.4; color:#7C6557;">
                      ¿Tienes problemas para ingresar o no reconoces esta solicitud?
                    </p>
                    <a href="${whatsappHelpUrl}" target="_blank" rel="noopener noreferrer" class="email-wa-btn" style="display:inline-block; padding:10px 20px; font-size:12.5px; font-weight:700; color:#15803D; background-color:#F0FDF4; border:1px solid #BBF7D0; border-radius:8px; text-decoration:none;">
                      Escribir al Consejo por WhatsApp
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td align="center" class="email-footer" style="background-color:#FAF7F2; border-top:1px solid #EDE4DA; padding:18px 24px;">
              <p class="email-body" style="margin:0 0 4px; font-size:12px; line-height:1.4; font-weight:600; color:#4A392F;">
                Parroquia María del Perpetuo Socorro · Pomalca, Chiclayo
              </p>
              <p class="email-muted" style="margin:0; font-size:11px; line-height:1.4; color:#7C6557;">
                &copy; ${currentYear} JUFRA Pomalca · Paz y Bien · Mensaje automático del Portal Fraterno
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
        `;

        // 1. Intentar PRIMERO con Gmail Nodemailer (Puerto 465 SSL Directo)
        const emailPass = process.env.EMAIL_PASS ? String(process.env.EMAIL_PASS).replace(/\s+/g, '') : '';
        const emailUser = String(process.env.EMAIL_USER || 'jufrapomalca@gmail.com').trim();
        const emailSubject = `Código de recuperación: ${resetCode} - JUFRA Pomalca`;

        if (emailPass && emailUser) {
            try {
                const nodemailer = require('nodemailer');
                const transporter = nodemailer.createTransport({
                    host: 'smtp.gmail.com',
                    port: 465,
                    secure: true,
                    auth: {
                        user: emailUser,
                        pass: emailPass
                    }
                });

                await transporter.sendMail({
                    from: `"JUFRA Pomalca" <${emailUser}>`,
                    to: usuario.email,
                    subject: emailSubject,
                    html: mensajeHtml
                });

                return res.status(200).json({ success: true, message: 'Código enviado al correo electrónico registrado.' });
            } catch (gmailErr) {
                console.error('Error enviando con Gmail SSL:', gmailErr.message);
            }
        }

        // 2. Fallback a Brevo API si Gmail falla
        if (process.env.BREVO_API_KEY) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 4000);

                const response = await fetch('https://api.brevo.com/v3/smtp/email', {
                    method: 'POST',
                    headers: {
                        'accept': 'application/json',
                        'api-key': process.env.BREVO_API_KEY,
                        'content-type': 'application/json'
                    },
                    body: JSON.stringify({
                        sender: {
                            name: 'JUFRA Pomalca',
                            email: emailUser || 'jufrapomalca@gmail.com'
                        },
                        to: [{ email: usuario.email, name: usuario.nombre }],
                        subject: emailSubject,
                        htmlContent: mensajeHtml
                    }),
                    signal: controller.signal
                });
                clearTimeout(timeoutId);

                if (response.ok) {
                    return res.status(200).json({ success: true, message: 'Código enviado al correo electrónico registrado.' });
                }
            } catch (brevoErr) {
                console.warn('Error con Brevo API fallback:', brevoErr.message);
            }
        }

        // Si ambos fallaron
        usuario.resetPasswordCode = undefined;
        usuario.resetPasswordExpire = undefined;
        await usuario.save({ validateBeforeSave: false });

        return res.status(500).json({ 
            success: false, 
            message: 'No se pudo despachar el correo en este momento. Por favor contacta al consejo por WhatsApp.' 
        });
    } catch (error) {
        console.error('Error en recuperar-password:', error);
        res.status(500).json({ success: false, message: 'Error en el servidor al enviar código', error: error.message });
    }
});

// @route   POST /api/auth/verificar-codigo
// @desc    Verificar que el código ingresado es correcto (máx 5 intentos)
// @access  Public
router.post('/verificar-codigo', otpVerifyLimiter, async (req, res) => {
    try {
        let { usernameOrEmail, codigo } = req.body;
        if (!usernameOrEmail || !codigo) {
            return res.status(400).json({ success: false, message: 'Falta información.' });
        }

        const query = usernameOrEmail.toString().trim();
        const isEmail = query.includes('@');
        let usuario = null;

        if (isEmail) {
            usuario = await Usuario.findOne({
                email: query.toLowerCase(),
                resetPasswordExpire: { $gt: new Date() }
            });
        } else {
            usuario = await Usuario.findOne({
                username: query,
                resetPasswordExpire: { $gt: new Date() }
            });
            if (!usuario) {
                const db = require('../db');
                const rawUser = await db('usuarios')
                    .whereRaw('LOWER(username) = ?', [query.toLowerCase()])
                    .where('reset_password_expire', '>', new Date())
                    .first();
                if (rawUser) usuario = Usuario.fromPostgres(rawUser);
            }
        }

        if (!usuario || !usuario.resetPasswordCode) {
            return res.status(400).json({ success: false, message: 'Código inválido o ha expirado.' });
        }

        const db = require('../db');
        const currentAttempts = Number(usuario.resetPasswordAttempts ?? usuario.reset_password_attempts ?? 0);
        if (currentAttempts >= 5) {
            await db('usuarios').where('id', usuario.id || usuario._id).update({
                reset_password_code: null,
                reset_password_expire: null,
                reset_password_attempts: 0
            });
            return res.status(429).json({ success: false, message: 'Demasiados intentos fallidos. Solicita un nuevo código.' });
        }

        const bcrypt = require('bcryptjs');
        const isMatch = await bcrypt.compare(codigo.toString().trim(), usuario.resetPasswordCode);

        if (!isMatch) {
            const nextAttempts = currentAttempts + 1;
            const updateFields = nextAttempts >= 5
                ? { reset_password_code: null, reset_password_expire: null, reset_password_attempts: 0 }
                : { reset_password_attempts: nextAttempts };
            await db('usuarios').where('id', usuario.id || usuario._id).update(updateFields);
            return res.status(nextAttempts >= 5 ? 429 : 400).json({
                success: false,
                message: nextAttempts >= 5
                    ? 'Código bloqueado por exceso de intentos. Solicita uno nuevo.'
                    : 'Código incorrecto.'
            });
        }

        res.status(200).json({ success: true, message: 'Código verificado correctamente.' });
    } catch (error) {
        console.error('Error en verificar-codigo:', error);
        res.status(500).json({ success: false, message: 'Error en el servidor al verificar código' });
    }
});

// @route   PUT /api/auth/reset-password
// @desc    Restablecer contraseña usando el código verificado (máx 5 intentos)
// @access  Public
router.put('/reset-password', otpVerifyLimiter, async (req, res) => {
    try {
        let { usernameOrEmail, codigo, newPassword } = req.body;
        if (!usernameOrEmail || !codigo || !newPassword) {
            return res.status(400).json({ success: false, message: 'Faltan datos.' });
        }

        if (newPassword.length < 6) {
            return res.status(400).json({ success: false, message: 'La contraseña debe tener al menos 6 caracteres.' });
        }

        const query = usernameOrEmail.toString().trim();
        const isEmail = query.includes('@');
        let usuario = null;

        if (isEmail) {
            usuario = await Usuario.findOne({
                email: query.toLowerCase(),
                resetPasswordExpire: { $gt: new Date() }
            });
        } else {
            usuario = await Usuario.findOne({
                username: query,
                resetPasswordExpire: { $gt: new Date() }
            });
            if (!usuario) {
                const db = require('../db');
                const rawUser = await db('usuarios')
                    .whereRaw('LOWER(username) = ?', [query.toLowerCase()])
                    .where('reset_password_expire', '>', new Date())
                    .first();
                if (rawUser) usuario = Usuario.fromPostgres(rawUser);
            }
        }

        if (!usuario || !usuario.resetPasswordCode) {
            return res.status(400).json({ success: false, message: 'Código inválido o expirado.' });
        }

        const db = require('../db');
        const currentAttempts = Number(usuario.resetPasswordAttempts ?? usuario.reset_password_attempts ?? 0);
        if (currentAttempts >= 5) {
            await db('usuarios').where('id', usuario.id || usuario._id).update({
                reset_password_code: null,
                reset_password_expire: null,
                reset_password_attempts: 0
            });
            return res.status(429).json({ success: false, message: 'Demasiados intentos fallidos. Solicita un nuevo código.' });
        }

        const bcrypt = require('bcryptjs');
        const isMatch = await bcrypt.compare(codigo.toString().trim(), usuario.resetPasswordCode);

        if (!isMatch) {
            const nextAttempts = currentAttempts + 1;
            const updateFields = nextAttempts >= 5
                ? { reset_password_code: null, reset_password_expire: null, reset_password_attempts: 0 }
                : { reset_password_attempts: nextAttempts };
            await db('usuarios').where('id', usuario.id || usuario._id).update(updateFields);
            return res.status(nextAttempts >= 5 ? 429 : 400).json({
                success: false,
                message: nextAttempts >= 5
                    ? 'Código bloqueado por exceso de intentos. Solicita uno nuevo.'
                    : 'Código incorrecto.'
            });
        }

        // Actualizar la contraseña e invalidar código OTP usado
        usuario.password = newPassword;
        usuario.resetPasswordCode = null;
        usuario.resetPasswordExpire = null;
        usuario.resetPasswordAttempts = 0;
        usuario.reset_password_code = null;
        usuario.reset_password_expire = null;
        usuario.reset_password_attempts = 0;
        await usuario.save();

        res.status(200).json({ success: true, message: 'Contraseña restablecida exitosamente. Ya puedes iniciar sesión.' });
    } catch (error) {
        console.error('Error en reset-password:', error);
        res.status(500).json({ success: false, message: 'Error en el servidor al restablecer contraseña' });
    }
});

module.exports = router;
