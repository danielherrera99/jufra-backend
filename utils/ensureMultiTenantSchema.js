const db = require('../db');

let schemaPromise = null;

async function ensureMultiTenantSchema() {
    if (schemaPromise) return schemaPromise;

    schemaPromise = (async () => {
        try {
            const pomalca = await db('fraternidades')
                .whereRaw('UPPER(nombre) LIKE ?', ['%POMALCA%'])
                .first();

            const pomalcaId = pomalca ? pomalca.id : null;

            const tablesWithFraternidad = [
                'peticiones',
                'espiritualidad',
                'cantos',
                'servicios',
                'formaciones',
                'documentos',
                'galeria',
                'mensajes'
            ];

            for (const t of tablesWithFraternidad) {
                await db.raw(`
                    ALTER TABLE ${t}
                    ADD COLUMN IF NOT EXISTS fraternidad_id UUID REFERENCES fraternidades(id) ON DELETE SET NULL
                `);

                if (t === 'mensajes') {
                    await db.raw(`
                        UPDATE mensajes m
                        SET fraternidad_id = u.fraternidad_id
                        FROM usuarios u
                        WHERE m.remitente_id = u.id
                          AND m.fraternidad_id IS NULL
                          AND u.fraternidad_id IS NOT NULL
                    `);
                }

                if (pomalcaId) {
                    await db(t).whereNull('fraternidad_id').update({ fraternidad_id: pomalcaId });
                }
            }

            const tablesWithNacional = [
                'peticiones',
                'espiritualidad',
                'cantos',
                'servicios',
                'formaciones',
                'documentos',
                'galeria',
                'anuncios',
                'eventos',
                'finanzas',
                'inventario'
            ];

            for (const t of tablesWithNacional) {
                await db.raw(`
                    ALTER TABLE ${t}
                    ADD COLUMN IF NOT EXISTS es_nacional BOOLEAN NOT NULL DEFAULT false
                `);
            }

            // Columnas enriquecidas para el portal público de cada fraternidad
            const fratColumns = [
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS descripcion TEXT',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS lema VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS direccion VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS horario_reunion VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS instagram VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS facebook VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS tiktok VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS banner_url TEXT',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS logo_url TEXT',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS latitud NUMERIC(10, 6)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS longitud NUMERIC(10, 6)'
            ];

            for (const colSql of fratColumns) {
                try {
                    await db.raw(colSql);
                } catch (colErr) {
                    // Columna ya existente o ignorar si ya fue aplicada
                }
            }

            // Tabla Maestra historial_hermanos y enlace persona_id en usuarios
            await db.raw(`
                CREATE TABLE IF NOT EXISTS historial_hermanos (
                    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    dni VARCHAR(20) UNIQUE NOT NULL,
                    nombres VARCHAR(120) NOT NULL,
                    apellido_paterno VARCHAR(100) NOT NULL,
                    apellido_materno VARCHAR(100),
                    sexo VARCHAR(30),
                    fecha_nacimiento DATE,
                    email VARCHAR(150),
                    telefono VARCHAR(30),
                    direccion VARCHAR(255),
                    distrito VARCHAR(100),
                    parroquia VARCHAR(150),
                    ocupacion VARCHAR(150),
                    talla_polo VARCHAR(10),
                    alergias TEXT,
                    tipo_sangre VARCHAR(10),
                    condiciones_medicas TEXT,
                    nombre_contacto_emergencia VARCHAR(150),
                    contacto_emergencia VARCHAR(30),
                    parentesco_contacto_emergencia VARCHAR(60),
                    fraternidad_id UUID REFERENCES fraternidades(id) ON DELETE SET NULL,
                    anio_nifra VARCHAR(20),
                    anio_adofra VARCHAR(20),
                    fecha_ingreso DATE,
                    fecha_iniciacion DATE,
                    fecha_aceptacion DATE,
                    fecha_comprometido DATE,
                    fecha_renovacion DATE,
                    etapa_actual VARCHAR(50) NOT NULL DEFAULT 'aspirante',
                    sacramentos VARCHAR(255),
                    ministerios_talentos TEXT,
                    estado_actual VARCHAR(50) NOT NULL DEFAULT 'activo',
                    fraternidad_anterior VARCHAR(150),
                    fecha_egreso_motivo TEXT,
                    observaciones TEXT,
                    origen_registro VARCHAR(50) DEFAULT 'consejo',
                    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
                    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
                )
            `);

            await db.raw('CREATE INDEX IF NOT EXISTS idx_historial_hermanos_dni ON historial_hermanos (dni)');
            await db.raw('CREATE INDEX IF NOT EXISTS idx_historial_hermanos_fraternidad ON historial_hermanos (fraternidad_id)');

            try {
                await db.raw('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS persona_id UUID UNIQUE REFERENCES historial_hermanos(id) ON DELETE SET NULL');
                await db.raw('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS dni VARCHAR(20)');
                await db.raw('CREATE INDEX IF NOT EXISTS idx_usuarios_persona_id ON usuarios (persona_id)');
            } catch (uColErr) {
                // Ignorar si ya existen
            }

            const formacionCols = [
                "ALTER TABLE formaciones ADD COLUMN IF NOT EXISTS categoria VARCHAR(60) DEFAULT 'carisma'",
                'ALTER TABLE formaciones ADD COLUMN IF NOT EXISTS autor_nombre VARCHAR(150)',
                'ALTER TABLE formaciones ADD COLUMN IF NOT EXISTS lecturas INTEGER NOT NULL DEFAULT 0'
            ];
            for (const fSql of formacionCols) {
                try {
                    await db.raw(fSql);
                } catch (fErr) {
                    // Ignorar si ya existe
                }
            }

            const actasCols = [
                'ALTER TABLE actas ADD COLUMN IF NOT EXISTS es_nacional BOOLEAN NOT NULL DEFAULT false',
                'ALTER TABLE actas ADD COLUMN IF NOT EXISTS lecturas INTEGER NOT NULL DEFAULT 0'
            ];
            for (const aSql of actasCols) {
                try {
                    await db.raw(aSql);
                } catch (aErr) {
                    // Ignorar si ya existe
                }
            }

            try {
                await db.raw('ALTER TABLE documentos ADD COLUMN IF NOT EXISTS lecturas INTEGER NOT NULL DEFAULT 0');
            } catch (dErr) {
                // Ignorar si ya existe
            }
        } catch (err) {
            console.error('⚠️ Error en ensureMultiTenantSchema:', err.message);
            schemaPromise = null;
        }
    })();

    return schemaPromise;
}

module.exports = ensureMultiTenantSchema;
