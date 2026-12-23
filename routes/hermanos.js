const express = require('express');
const router = express.Router();
const QRCode = require('qrcode');
const Usuario = require('../models/Usuario');
const Fraternidad = require('../models/Fraternidad');
const { proteger, autorizarRoles } = require('../middleware/auth');

// @route   GET /api/hermanos
// @desc    Obtener todos los hermanos
// @access  Private
router.get('/', proteger, async (req, res) => {
    try {
        let query = { activo: true };

        // Si es admin o consejo, permitir ver inactivos/pendientes
        const esSuperAdmin = req.usuario.rol === 'superadmin' || req.usuario.rol === 'admin_nacional';
        const esAdmin = esSuperAdmin ||
            req.usuario.rol === 'admin' ||
            req.usuario.rol === 'consejo' ||
            ['coordinador', 'vice-coordinador', 'secretario', 'tesorero', 'formador', 'animador'].includes(req.usuario.cargo);

        if (esAdmin) {
            if (req.query.todos === 'true') {
                query = {};
            } else if (req.query.pendientes === 'true') {
                query = { activo: false };
            }
        }

        // Filtro Multi-Tenant por fraternidad
        if (esSuperAdmin) {
            if (req.query.fraternidadId && req.query.fraternidadId !== 'all-peru' && req.query.fraternidadId !== 'all') {
                query.fraternidadId = req.query.fraternidadId;
            }
        } else {
            const fratId = req.usuario.fraternidadId || req.usuario.fraternidad_id;
            if (fratId) {
                query.fraternidadId = fratId;
            }
        }

        const hermanos = await Usuario.find(query)
            .select('-password')
            .sort({ nombre: 1 });

        res.status(200).json({
            success: true,
            count: hermanos.length,
            hermanos
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener hermanos',
            error: error.message
        });
    }
});

// @route   GET /api/hermanos/:id
// @desc    Obtener un hermano por ID
// @access  Private
router.get('/:id', proteger, async (req, res) => {
    try {
        const hermano = await Usuario.findById(req.params.id).select('-password');

        if (!hermano) {
            return res.status(404).json({
                success: false,
                message: 'Hermano no encontrado'
            });
        }

        res.status(200).json({
            success: true,
            hermano
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener hermano',
            error: error.message
        });
    }
});

// @route   POST /api/hermanos
// @desc    Crear un hermano directamente desde el panel administrativo
// @access  Private (Admin/Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const esSuperAdmin = req.usuario.rol === 'superadmin' || req.usuario.rol === 'admin_nacional';
        const {
            nombre, apellido, username, email, password, telefono,
            rol, cargo, etapaFormacion, etapa_formacion,
            nombreContactoEmergencia, contactoEmergencia, activo
        } = req.body;

        if (!nombre || !apellido || !username) {
            return res.status(400).json({
                success: false,
                message: 'Nombre, apellido y nombre de usuario son requeridos'
            });
        }

        const cleanUsername = String(username).trim();
        const cleanEmail = email && String(email).trim() !== '' ? String(email).trim() : undefined;

        const orConditions = [{ username: cleanUsername }];
        if (cleanEmail) orConditions.push({ email: cleanEmail });

        const existe = await Usuario.findOne({ $or: orConditions });
        if (existe) {
            return res.status(400).json({
                success: false,
                message: existe.username === cleanUsername
                    ? 'El nombre de usuario ya está en uso'
                    : 'El correo electrónico ya está registrado'
            });
        }

        let targetFratId = esSuperAdmin
            ? (req.body.fraternidadId || req.body.fraternidad_id || req.query.fraternidadId || req.usuario.fraternidadId || req.usuario.fraternidad_id)
            : (req.usuario.fraternidadId || req.usuario.fraternidad_id);

        if (!targetFratId || targetFratId === 'all-peru' || targetFratId === 'all') {
            const pomalca = await Fraternidad.findOne({ nombre: 'JUFRA POMALCA' });
            if (pomalca) targetFratId = pomalca._id || pomalca.id;
        }

        const initialPassword = (password && String(password).trim().length >= 6)
            ? String(password).trim()
            : 'jufra1234';

        const nuevoHermano = await Usuario.create({
            nombre: String(nombre).trim(),
            apellido: String(apellido).trim(),
            username: cleanUsername,
            email: cleanEmail,
            password: initialPassword,
            telefono: telefono || '',
            rol: rol || 'miembro',
            cargo: cargo || 'ninguno',
            etapaFormacion: etapaFormacion || etapa_formacion || 'aspirante',
            nombreContactoEmergencia: nombreContactoEmergencia || '',
            contactoEmergencia: contactoEmergencia || '',
            activo: activo !== undefined ? Boolean(activo) : true,
            fraternidadId: targetFratId
        });

        const qrData = JSON.stringify({
            id: nuevoHermano._id,
            nombre: nuevoHermano.nombreCompleto || `${nuevoHermano.nombre} ${nuevoHermano.apellido}`,
            username: nuevoHermano.username
        });
        nuevoHermano.codigoQR = await QRCode.toDataURL(qrData);
        await nuevoHermano.save();

        const hermanoResp = await Usuario.findById(nuevoHermano._id).select('-password');
        res.status(201).json({
            success: true,
            message: 'Hermano creado exitosamente',
            hermano: hermanoResp
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al crear hermano',
            error: error.message
        });
    }
});

// @route   PUT /api/hermanos/:id
// @desc    Actualizar información de un hermano
// @access  Private (Admin/Consejo)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const esSuperAdmin = req.usuario.rol === 'superadmin' || req.usuario.rol === 'admin_nacional';
        const camposPermitidos = [
            'nombre', 'apellido', 'telefono', 'fechaNacimiento',
            'fechaIngreso', 'fechaPromesa', 'rol', 'cargo',
            'foto', 'activo', 'username', 'password', 'email',
            'etapaFormacion', 'etapa_formacion',
            'nombreContactoEmergencia', 'contactoEmergencia'
        ];

        // Solo Super Admin puede reasignar a un hermano de fraternidad
        if (esSuperAdmin) {
            camposPermitidos.push('fraternidadId', 'fraternidad_id');
        }

        let hermano = await Usuario.findById(req.params.id);

        if (!hermano) {
            return res.status(404).json({
                success: false,
                message: 'Hermano no encontrado'
            });
        }

        camposPermitidos.forEach(campo => {
            const valor = req.body[campo];
            if (valor !== undefined) {
                // Si es password, solo actualizar si tiene contenido y longitud válida
                if (campo === 'password') {
                    if (valor && valor.trim().length >= 6) {
                        hermano[campo] = valor;
                    }
                    return;
                }

                // Campos obligatorios: no permitir vacíos
                if (['nombre', 'apellido', 'username'].includes(campo) && (!valor || valor.trim() === '')) {
                    return;
                }

                // Campos opcionales: permitir vacíos (convertir a null si es fecha o string vacío)
                if (['fechaNacimiento', 'fechaIngreso', 'fechaPromesa', 'email'].includes(campo)) {
                    if (valor === '' || valor === null) {
                        if (campo === 'email') {
                            hermano[campo] = undefined;
                        } else {
                            hermano[campo] = null;
                        }
                    } else {
                        hermano[campo] = valor;
                    }
                } else {
                    // Otros campos (telefono, rol, cargo, email, etc.)
                    hermano[campo] = valor;
                }
            }
        });

        // Sincronizar campos duplicados camelCase/snake_case para que BaseModel.toPostgres persista siempre el valor actualizado
        if (req.body.etapaFormacion !== undefined || req.body.etapa_formacion !== undefined) {
            const nuevaEtapa = req.body.etapaFormacion ?? req.body.etapa_formacion;
            hermano.etapaFormacion = nuevaEtapa;
            hermano.etapa_formacion = nuevaEtapa;
        }
        if (esSuperAdmin && (req.body.fraternidadId !== undefined || req.body.fraternidad_id !== undefined)) {
            const nuevaFrat = req.body.fraternidadId ?? req.body.fraternidad_id;
            hermano.fraternidadId = nuevaFrat;
            hermano.fraternidad_id = nuevaFrat;
        }

        await hermano.save();

        // Devolver hermano sin password
        hermano = await Usuario.findById(req.params.id).select('-password');

        // Sincronizar cambios hacia historial_hermanos si está vinculado
        const { syncUsuarioToHistorial } = require('../utils/syncHermanoUsuario');
        await syncUsuarioToHistorial(hermano);

        // Sincronizar pase de Google Wallet si el hermano ya lo tenía guardado
        try {
            const fratIdSync = hermano?.fraternidadId || hermano?.fraternidad_id;
            const frat = fratIdSync ? await Fraternidad.findById(fratIdSync) : null;
            const { syncGoogleWalletObject } = require('../utils/googleWallet');
            await syncGoogleWalletObject({ usuario: hermano, fraternidad: frat });
        } catch (_) {
            // No bloquear la actualización del hermano si Google Wallet no está configurado
        }

        res.status(200).json({
            success: true,
            message: 'Hermano actualizado exitosamente',
            hermano
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar hermano',
            error: error.message
        });
    }
});

// @route   GET /api/hermanos/aniversarios/proximos
// @desc    Obtener próximos aniversarios (ingreso y promesa)
// @access  Private
router.get('/aniversarios/proximos', proteger, async (req, res) => {
    try {
        const hoy = new Date();
        const mesActual = hoy.getMonth();
        const diaActual = hoy.getDate();

        const hermanos = await Usuario.find({ activo: true }).select('-password');

        const aniversarios = hermanos.map(hermano => {
            const aniversariosHermano = [];

            // Aniversario de ingreso
            if (hermano.fechaIngreso) {
                const fechaIngreso = new Date(hermano.fechaIngreso);
                const mesIngreso = fechaIngreso.getMonth();
                const diaIngreso = fechaIngreso.getDate();

                aniversariosHermano.push({
                    hermano: {
                        id: hermano._id,
                        nombre: hermano.nombreCompleto,
                        foto: hermano.foto
                    },
                    tipo: 'ingreso',
                    fecha: new Date(hoy.getFullYear(), mesIngreso, diaIngreso),
                    años: hoy.getFullYear() - fechaIngreso.getFullYear()
                });
            }

            // Aniversario de promesa
            if (hermano.fechaPromesa) {
                const fechaPromesa = new Date(hermano.fechaPromesa);
                const mesPromesa = fechaPromesa.getMonth();
                const diaPromesa = fechaPromesa.getDate();

                aniversariosHermano.push({
                    hermano: {
                        id: hermano._id,
                        nombre: hermano.nombreCompleto,
                        foto: hermano.foto
                    },
                    tipo: 'promesa',
                    fecha: new Date(hoy.getFullYear(), mesPromesa, diaPromesa),
                    años: hoy.getFullYear() - fechaPromesa.getFullYear()
                });
            }

            return aniversariosHermano;
        }).flat();

        // Filtrar próximos 30 días
        const proximos = aniversarios.filter(aniv => {
            const diff = aniv.fecha - hoy;
            return diff >= 0 && diff <= 30 * 24 * 60 * 60 * 1000;
        }).sort((a, b) => a.fecha - b.fecha);

        res.status(200).json({
            success: true,
            count: proximos.length,
            aniversarios: proximos
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener aniversarios',
            error: error.message
        });
    }
});

// @route   DELETE /api/hermanos/:id
// @desc    Eliminar hermano (Si está pendiente: hard delete. Si está activo: soft delete)
// @access  Private (Admin/Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const hermano = await Usuario.findById(req.params.id);

        if (!hermano) {
            return res.status(404).json({
                success: false,
                message: 'Hermano no encontrado'
            });
        }

        // Si el usuario ya está inactivo (pendiente), eliminarlo físicamente
        if (!hermano.activo) {
            await Usuario.findByIdAndDelete(req.params.id);
            return res.status(200).json({
                success: true,
                message: 'Solicitud rechazada y eliminada permanentemente'
            });
        }

        // Si el usuario está activo, desactivarlo (soft delete)
        hermano.activo = false;
        await hermano.save();

        res.status(200).json({
            success: true,
            message: 'Hermano desactivado exitosamente'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar hermano',
            error: error.message
        });
    }
});

// @route   GET /api/hermanos/comunicacion/historial
// @desc    Obtener historial de comunicados y avisos Wallet enviados
// @access  Private (Admin/Consejo)
router.get('/comunicacion/historial', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const db = require('../db');
        const { isSuperAdmin, isAllFilter, getUserFraternidadId } = require('../utils/multiTenantFilter');

        const esSuper = isSuperAdmin(req.usuario);
        const qFrat = req.query?.fraternidadId;
        const targetFratId = esSuper
            ? (!isAllFilter(qFrat) ? qFrat : null)
            : getUserFraternidadId(req.usuario);

        let query = db('comunicaciones_historial as c')
            .leftJoin('usuarios as u', 'c.enviado_por', 'u.id')
            .select(
                'c.*',
                'u.nombre as autor_nombre',
                'u.apellido as autor_apellido'
            );

        if (targetFratId) {
            query = query.where(function () {
                this.where('c.fraternidad_id', targetFratId).orWhere('c.es_nacional', true);
            });
        }

        const historial = await query.orderBy('c.created_at', 'desc').limit(40);
        res.json({ success: true, historial });
    } catch (error) {
        console.error('Error al obtener historial de comunicación:', error);
        res.status(500).json({ success: false, message: 'Error al obtener historial' });
    }
});

// @route   POST /api/hermanos/comunicacion/masivo
// @desc    Enviar correos masivos o individuales a la fraternidad/externos
// @access  Private (Admin/Consejo)
router.post('/comunicacion/masivo', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const db = require('../db');
        const { isSuperAdmin, isAllFilter, getUserFraternidadId, parseEsNacional, resolveTargetFraternidadId } = require('../utils/multiTenantFilter');
        const { filtro, asunto, mensaje, correoManual, usuarioId, resumenAudiencia } = req.body;

        if (!asunto || !mensaje) {
            return res.status(400).json({ success: false, message: 'Asunto y mensaje son requeridos.' });
        }

        const esNacional = parseEsNacional(req);
        const esSuper = isSuperAdmin(req.usuario);
        const qFrat = req.body?.fraternidadId || req.query?.fraternidadId;
        const scopeFratId = esNacional && esSuper
            ? null
            : (esSuper ? (!isAllFilter(qFrat) ? qFrat : null) : getUserFraternidadId(req.usuario));

        let destinatarios = [];

        // Caso 1: Correo manual externo
        if (filtro === 'manual' && correoManual) {
            destinatarios = [{ email: correoManual.trim().toLowerCase(), name: 'Invitado Externo' }];
        }
        // Caso 2: Un solo hermano específico
        else if (filtro === 'individual' && usuarioId) {
            const u = await Usuario.findById(usuarioId).select('nombre email');
            if (!u || !u.email) {
                return res.status(400).json({ success: false, message: 'El usuario seleccionado no existe o no tiene correo registrado.' });
            }
            destinatarios = [{ email: u.email, name: u.nombre }];
        }
        // Caso 3: Filtro grupal (Todos, Rol, Etapa)
        else {
            let q = db('usuarios').where('activo', true).whereNotNull('email').where('email', '<>', '');
            if (scopeFratId) {
                q = q.where('fraternidad_id', scopeFratId);
            }
            if (filtro && filtro !== 'todos') {
                if (['admin', 'consejo', 'miembro'].includes(filtro)) {
                    q = q.where('rol', filtro);
                } else if (filtro === 'aspirante') {
                    q = q.where('etapa_formacion', 'aspirante');
                } else if (filtro === 'iniciado') {
                    q = q.whereIn('etapa_formacion', ['iniciado', 'iniciacion']);
                } else if (filtro === 'en_formacion') {
                    q = q.whereIn('etapa_formacion', ['en_formacion', 'aceptado', 'aceptacion']);
                } else if (filtro === 'promesado') {
                    q = q.whereIn('etapa_formacion', ['promesado', 'comprometido', 'compromiso']);
                }
            }

            const usuarios = await q.select('nombre', 'email');
            if (usuarios.length === 0) {
                return res.status(400).json({ success: false, message: 'No se encontraron destinatarios con correo registrado para este filtro.' });
            }
            destinatarios = usuarios.map(u => ({ email: u.email, name: u.nombre }));
        }

        const emailUser = process.env.EMAIL_USER || 'jufrapomalca@gmail.com';
        const emailPass = process.env.EMAIL_PASS || 'gglvrdhmydjlnocq';
        const htmlContent = `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #1c120c; max-width: 560px; margin: 0 auto; border: 1px solid #e7ddd2; border-radius: 14px; overflow: hidden; background: #ffffff;">
                <div style="height: 4px; background: #c2410c;"></div>
                <div style="background: #1a100b; color: #ffffff; padding: 22px 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 20px; font-weight: 800;">Comunicado JUFRA Pomalca</h1>
                    <p style="margin: 4px 0 0; font-size: 11px; color: #f59e0b; letter-spacing: 0.12em; text-transform: uppercase; font-weight: 700;">Juventud Franciscana del Perú</p>
                </div>
                <div style="padding: 24px; font-size: 14.5px; color: #4a392f;">
                    ${String(mensaje)
                        .replace(/&/g, '&amp;')
                        .replace(/</g, '&lt;')
                        .replace(/>/g, '&gt;')
                        .replace(/\n/g, '<br>')}
                </div>
                <div style="background: #faf7f2; padding: 14px 20px; font-size: 11.5px; color: #7c6557; text-align: center; border-top: 1px solid #ede4da;">
                    <p style="margin: 0 0 3px; font-weight: 600; color: #4a392f;">Parroquia María del Perpetuo Socorro · Pomalca, Chiclayo</p>
                    <p style="margin: 0;">Mensaje oficial enviado desde el Portal Fraterno de JUFRA.</p>
                </div>
            </div>
        `;

        let enviado = false;
        let brevoErrorMsg = '';
        let gmailErrorMsg = '';

        // 1. Intentar con Brevo API si está configurada
        if (process.env.BREVO_API_KEY) {
            try {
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
                            email: emailUser
                        },
                        to: destinatarios,
                        subject: asunto,
                        htmlContent
                    })
                });

                if (response.ok) {
                    enviado = true;
                } else {
                    const errorData = await response.json().catch(() => ({}));
                    brevoErrorMsg = errorData.message || `HTTP ${response.status}`;
                    console.warn('Brevo API rechazó el envío, intentando fallback Gmail:', brevoErrorMsg);
                }
            } catch (brevoErr) {
                brevoErrorMsg = brevoErr.message;
                console.warn('Error de red con Brevo API, intentando fallback Gmail:', brevoErrorMsg);
            }
        }

        // 2. Fallback automático a Gmail Nodemailer (SSL 465) si Brevo falla o bloquea IP
        if (!enviado && emailPass && emailUser) {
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

                const emails = destinatarios.map(d => d.email).filter(Boolean);
                if (emails.length === 1) {
                    await transporter.sendMail({
                        from: `"JUFRA Pomalca" <${emailUser}>`,
                        to: emails[0],
                        subject: asunto,
                        html: htmlContent
                    });
                } else {
                    await transporter.sendMail({
                        from: `"JUFRA Pomalca" <${emailUser}>`,
                        to: emailUser,
                        bcc: emails,
                        subject: asunto,
                        html: htmlContent
                    });
                }
                enviado = true;
            } catch (gmailErr) {
                gmailErrorMsg = gmailErr.message;
                console.error('Error en fallback Gmail Nodemailer:', gmailErrorMsg);
            }
        }

        if (!enviado) {
            return res.status(502).json({
                success: false,
                message: 'No se pudo enviar el correo en este momento.',
                error: brevoErrorMsg || gmailErrorMsg || 'Configuración de correo no disponible en el servidor.'
            });
        }

        // Registrar en historial
        try {
            await db('comunicaciones_historial').insert({
                canal: 'correo',
                filtro: filtro || 'todos',
                asunto: String(asunto).trim(),
                mensaje: String(mensaje).trim(),
                destinatarios_resumen: resumenAudiencia || (filtro === 'manual' ? correoManual : `${destinatarios.length} destinatario(s)`),
                destinatarios_count: destinatarios.length,
                fraternidad_id: esNacional ? null : resolveTargetFraternidadId(req),
                es_nacional: esNacional,
                enviado_por: req.usuario.id || req.usuario._id
            });
        } catch (histErr) {
            console.warn('No se pudo guardar en historial de comunicación:', histErr.message);
        }

        return res.status(200).json({
            success: true,
            message: `Comunicado enviado exitosamente a ${destinatarios.length} destinatario(s).`
        });
    } catch (error) {
        console.error('Error en envío masivo:', error);
        res.status(500).json({
            success: false,
            message: 'Error al enviar el comunicado masivo',
            error: error.message
        });
    }
});

module.exports = router;
