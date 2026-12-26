import express from 'express';
import cookieParser from 'cookie-parser';
import { engine } from 'express-handlebars';
import handlebars from 'handlebars';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import cron from 'node-cron';
import pool, { ssoPool } from './vendor/db.mjs';
import { registerMainportalContext, mainportalEventAccess } from './vendor/mainportal-context.mjs';
import { mlog } from './vendor/logs.js';
import { registerHelpers } from './vendor/hlp.mjs';
import {
    attachAuthUser,
    requireApiAuth,
    requirePageAuth,
    requirePermission,
    setupAuthRoutes,
    validChildQuery
} from './vendor/auth.mjs';
import {
    assertActiveUsers,
    getActiveUserById,
    getActiveUsersByIds,
    getCalendarAdmins,
    getChildrenForParent,
    getKafById,
    listActiveUsers,
    listClasses,
    listDepartments,
    parseIdList,
    STAFF_ROLE_IDS
} from './vendor/sso.mjs';
import {
    GOOGLE_SYNC_INTERVALS,
    authorizationURL as googleAuthorizationURL,
    createManagedCalendar,
    decryptGoogleRefreshToken,
    encryptGoogleRefreshToken,
    exchangeGoogleAuthorizationCode,
    getGoogleCalendarConfig,
    googleCalendarClient,
    googleCalendarConfigured,
    googleErrorDetails,
    revokeGoogleRefreshToken
} from './vendor/google-calendar.mjs';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const editableStatuses = new Set(['WAITING_ADMIN', 'REJECTED']);
const visibleStatuses = new Set(['APPROVED', 'COMPLETED', 'CANCELED']);
const audienceTypes = new Set(['class', 'parallel', 'department', 'specific_users', 'all', 'multiple_classes']);
const levels = new Set(['school', 'city', 'regional', 'national', 'international']);
const rewardTypes = new Set(['none', 'educational', 'competitive']);
const googleOAuthStateCookieName = 'calendar.google.oauth.state';
const googleSyncInFlight = new Set();
const YEAR_PLAN_IMPORT = Object.freeze({
    sourceName: 'График года',
    sheetName: '26-27',
    startDate: '2026-08-22',
    expectedCreatorName: 'Юникова Марина Витальевна',
    defaultEventType: 'Досуговое',
    previewTtlSeconds: 15 * 60
});
// A deliberately narrow, reviewable correction set for the one imported 26-27 snapshot.
// It is not a generic "title case" operation: abbreviations and uncertain source text stay intact.
export const YEAR_PLAN_TITLE_NORMALIZATION = Object.freeze({
    sourceSnapshotHash: '0e6fdab0be0ccaf57d8f86fb4dc843e8039947c93067fef177cf7980c3df3011',
    expectedEventCount: 136,
    corrections: Object.freeze([
        { from: '1 лис по классам', to: '1 Лис по классам', expected: 1 },
        { from: '3 лис по классам', to: '3 Лис по классам', expected: 1 },
        { from: '4 лис по классам', to: '4 Лис по классам', expected: 1 },
        { from: '5 лис по классам', to: '5 Лис по классам', expected: 1 },
        { from: '6 лис по классам', to: '6 Лис по классам', expected: 1 },
        { from: '7 лис по классам', to: '7 Лис по классам', expected: 1 },
        { from: '8 лис по классам', to: '8 Лис по классам', expected: 1 },
        { from: '9 лис по классам', to: '9 Лис по классам', expected: 1 },
        { from: '10 лис по классам', to: '10 Лис по классам', expected: 1 },
        { from: '11 лис по классам', to: '11 Лис по классам', expected: 1 },
        { from: '12 лис по классам', to: '12 Лис по классам', expected: 1 },
        { from: '13 лис по классам', to: '13 Лис по классам', expected: 1 },
        { from: '14 лис по классам', to: '14 Лис по классам', expected: 1 },
        { from: '15 лис по классам', to: '15 Лис по классам', expected: 1 },
        { from: '16 лис по классам', to: '16 Лис по классам', expected: 1 },
        { from: '17 лис по классам', to: '17 Лис по классам', expected: 1 },
        { from: 'день полетов в аэротрубе', to: 'День полётов в аэротрубе', expected: 2 },
        { from: 'без парламента', to: 'Без парламента', expected: 1 },
        { from: 'осенний бал (кафедра естест.наук и английского)', to: 'Осенний бал (кафедра естественных наук и английского языка)', expected: 1 },
        { from: 'творческая встреча с детским писателем', to: 'Творческая встреча с детским писателем', expected: 1 },
        { from: 'литературный вечер', to: 'Литературный вечер', expected: 1 },
        { from: 'литературный выезд?', to: 'Литературный выезд?', expected: 1 },
        { from: 'каникулы', to: 'Каникулы', expected: 23 },
        { from: 'день народного единства/пич 1', to: 'День народного единства / ПИЧ 1', expected: 1 },
        { from: 'День народного единства/пич 1', to: 'День народного единства / ПИЧ 1', expected: 1 },
        { from: 'осенний шахматный турнир', to: 'Осенний шахматный турнир', expected: 2 },
        { from: 'День любителей поспать - день пижам', to: 'День любителей поспать — день пижам', expected: 1 },
        { from: 'приглашенный гость?', to: 'Приглашённый гость?', expected: 1 },
        { from: 'приглашенный гость каф анг: пилот гражланской авиации', to: 'Приглашённый гость кафедры английского языка: пилот гражданской авиации', expected: 1 },
        { from: 'викторина  по великим ученым', to: 'Викторина по великим учёным', expected: 1 },
        { from: 'международный день женщин и девочек в науке', to: 'Международный день женщин и девочек в науке', expected: 1 },
        { from: 'весенний шахматный турнир', to: 'Весенний шахматный турнир', expected: 2 },
        { from: 'меропритие от кафедры математики для 7,8,10 кл геометрия Петербурга', to: 'Мероприятие от кафедры математики для 7, 8 и 10 классов: «Геометрия Петербурга»', expected: 1 },
        { from: 'мероприятие с НА и НН', to: 'Мероприятие с НА и НН', expected: 1 }
    ]),
    editorialReview: Object.freeze([
        { title: '9-11 профориентация приглашенный выпускник ВШЭ кафедра истории', reason: 'Неясны аудитория и роль кафедры.' },
        { title: 'Рождество ????', reason: 'В исходнике отсутствует уточнение мероприятия.' },
        { title: 'Праздник в школе у началки точно спектакль', reason: 'Нужно подтвердить фактический формат мероприятия.' },
        { title: '??? сотрудник ИТМО или международный Яндекс приглашенный гость от каф мат', reason: 'В исходнике не определён приглашённый гость.' },
        { title: 'Чемпионат ТЭО по 8 кл /9 кл Лис к 10-11 на встречу с приглашенным гостем', reason: 'Нужно подтвердить распределение по классам.' },
        { title: 'Гос.выходной', reason: 'Нужно подтвердить полное наименование.' },
        { title: 'День Числа Пи (кафедра математики)', reason: 'Стилистика названия может быть намеренной.' },
        { title: '9-11 уроки', reason: 'Нужно подтвердить, что это именно уроки для 9–11 классов.' },
        { title: 'ДР школы', reason: 'В исходнике используется внутренняя аббревиатура.' },
        { title: 'Праздник ПЗ', reason: 'В исходнике используется внутренняя аббревиатура.' }
    ])
});
const YEAR_PLAN_SOURCE_COLUMNS = Object.freeze([
    { index: 2, label: 'Начальная школа', grades: [1, 2, 3, 4] },
    { index: 3, label: '5-6 классы', grades: [5, 6] },
    { index: 4, label: '7-9 классы', grades: [7, 8, 9] },
    { index: 5, label: '10-11 классы', grades: [10, 11] }
]);
const YEAR_PLAN_HEADER = Object.freeze(['Уч. нед.', 'Дата', 'Начальная школа', '5-6 классы', '7-9 классы', '10-11 классы', 'комментарии']);

app.set('trust proxy', 1);
registerHelpers(handlebars);
app.engine('.hbs', engine({
    extname: '.hbs',
    defaultLayout: 'main',
    layoutsDir: path.join(__dirname, 'views/layouts'),
    partialsDir: path.join(__dirname, 'views/partials'),
    handlebars
}));
app.set('view engine', '.hbs');
app.set('views', path.join(__dirname, 'views'));
registerMainportalContext(app, express, pool, ssoPool);
app.use(express.urlencoded({ extended: true, limit: '512kb' }));
app.use(express.json({ limit: '512kb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
app.use(attachAuthUser);
setupAuthRoutes(app);

// Legacy bookmark URLs are redirects only; they never process local credentials.
app.all('/auth/login', (req, res) => res.redirect(303, '/api/auth/login'));
app.all('/auth/logout', (req, res) => res.redirect(303, '/api/auth/logout'));

app.use(async (req, res, next) => {
    res.locals.user = req.authUser || null;
    res.locals.isAuthenticated = Boolean(req.authUser);
    res.locals.canImportYearPlan = canImportYearPlan(req.authUser);
    res.locals.notifications = [];
    res.locals.unreadCount = 0;
    if (!req.authUser) return next();
    res.set('Cache-Control', 'private, no-store');
    if (req.path.startsWith('/api/')) return next();
    try {
        const [notifications] = await pool.query(
            'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 5',
            [req.authUser.id]
        );
        const [unread] = await pool.query(
            'SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0',
            [req.authUser.id]
        );
        res.locals.notifications = notifications;
        res.locals.unreadCount = Number(unread[0]?.count || 0);
        if (req.authUser.type === 6) {
            const children = await getChildrenForParent(req.authUser.id);
            res.locals.user = { ...req.authUser, child_kaf_name: children.map((child) => child.kaf_name).filter(Boolean).join(', ') || 'Не указан' };
        }
        next();
    } catch (error) {
        mlog('[ERROR]', 'Не удалось загрузить пользовательский контекст', error.code || error.message);
        next();
    }
});

function user(req) {
    return req.authUser;
}

function pageError(res, status, message) {
    if (res.req && wantsJSON(res.req)) return apiError(res, status, message);
    return res.status(status).type('text').send(message);
}

function apiError(res, status, message) {
    return res.status(status).json({ error: message });
}

function wantsJSON(req) {
    return req.path.startsWith('/api/') || String(req.get('accept') || '').includes('application/json');
}

function successResponse(req, res, payload = {}) {
    return wantsJSON(req) ? res.json({ success: true, ...payload }) : null;
}

const workspaceViews = new Set(['calendar', 'mine', 'children', 'moderation', 'history', 'reviews', 'analytics', 'import', 'settings', 'google-calendar', 'notifications']);
const workspaceViewAliases = Object.freeze({
    all: 'calendar',
    archive: 'history',
    calendar: 'calendar',
    mine: 'mine',
    children: 'children',
    moderation: 'moderation',
    history: 'history',
    reviews: 'reviews',
    analytics: 'analytics',
    import: 'import',
    settings: 'settings',
    google: 'google-calendar',
    'google-calendar': 'google-calendar',
    notifications: 'notifications'
});

export function workspaceScopeForView(view) {
    return Object.freeze({ history: 'archive', calendar: 'all' })[view] || view || 'all';
}

export function normalizeWorkspaceView(value, actor = null) {
    const requested = workspaceViewAliases[String(value || '').toLowerCase()] || 'calendar';
    if (!workspaceViews.has(requested)) return 'calendar';
    if (!actor) return requested;
    if (requested === 'children' && !actor.permissions?.view_children) return 'calendar';
    if (requested === 'moderation' && !actor.permissions?.moderate_event) return 'calendar';
    if (requested === 'analytics' && !actor.permissions?.view_analytics) return 'calendar';
    if (requested === 'settings' && !actor.permissions?.manage_settings) return 'calendar';
    if (requested === 'import' && !canImportYearPlan(actor)) return 'calendar';
    return requested;
}

export function workspaceDefaultView(actor, pendingCount = 0) {
    if (actor?.permissions?.moderate_event) return Number(pendingCount) > 0 ? 'moderation' : 'calendar';
    if (actor?.permissions?.view_children) return 'children';
    if (actor?.permissions?.create_event) return 'mine';
    return 'calendar';
}

export function workspaceNavigation(actor, { pendingCount = 0, unreadCount = 0 } = {}) {
    const item = (view, label, icon, count = 0) => ({
        view,
        label,
        icon,
        count: Number(count) || 0,
        href: workspaceURL({ view })
    });
    const navigation = [item('calendar', 'Календарь', 'calendar')];
    if (actor?.permissions?.view_children) navigation.push(item('children', 'Дети', 'users'));
    else if (actor?.permissions?.create_event) navigation.push(item('mine', 'Созданные мной', 'bookmark'));
    if (actor?.permissions?.moderate_event) navigation.push(item('moderation', 'Модерация', 'shield', pendingCount));
    navigation.push(item('history', 'История', 'archive'));
    navigation.push(item('reviews', 'Отзывы', 'star'));
    if (actor?.permissions?.view_analytics) navigation.push(item('analytics', 'Аналитика', 'chart'));
    if (canImportYearPlan(actor)) navigation.push(item('import', 'Импорт плана', 'upload'));
    if (actor?.permissions?.manage_settings) navigation.push(item('settings', 'Настройки', 'settings'));
    navigation.push(item('google-calendar', 'Google Calendar', 'calendar'));
    navigation.push(item('notifications', 'Уведомления', 'bell', unreadCount));
    return navigation;
}

function workspaceViewFromQuery(query, actor, pendingCount = 0) {
    const explicit = query.view || query.scope || query.panel;
    return explicit ? normalizeWorkspaceView(explicit, actor) : workspaceDefaultView(actor, pendingCount);
}

export function workspaceURL(params = {}) {
    const canonical = { ...params };
    if (!canonical.view && (canonical.scope || canonical.panel)) {
        const legacy = canonical.scope || canonical.panel;
        canonical.view = workspaceViewAliases[String(legacy).toLowerCase()] || undefined;
        delete canonical.scope;
        delete canonical.panel;
    }
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(canonical)) {
        if (value != null && value !== '' && value !== 'all') search.set(key, String(value));
    }
    const suffix = search.toString();
    return suffix ? `/?${suffix}` : '/';
}

function workspaceRedirect(req, res, params = {}) {
    const response = successResponse(req, res, params);
    return response || res.redirect(303, workspaceURL(params));
}

export function toSqlDateTime(value, field) {
    const raw = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/.test(raw)) {
        throw new Error(`Некорректная дата: ${field}`);
    }
    const normalized = `${raw.replace('T', ' ')}${raw.length === 16 ? ':00' : ''}`;
    const iso = normalized.replace(' ', 'T');
    const parsed = new Date(iso + 'Z');
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== iso || Number(iso.slice(0, 4)) < 1000) {
        throw new Error(`Некорректная дата: ${field}`);
    }
    return normalized;
}

function importError(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function normalizedText(value) {
    return String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizedPersonName(value) {
    return normalizedText(value).toLocaleLowerCase('ru-RU');
}

function sameUserId(left, right) {
    const leftId = Number(left);
    const rightId = Number(right);
    return Number.isSafeInteger(leftId) && leftId > 0 && leftId === rightId;
}

export function canImportYearPlan(actor) {
    return Boolean(
        actor?.permissions?.create_event
        && STAFF_ROLE_IDS.includes(Number(actor.type))
        && normalizedPersonName(actor.name) === normalizedPersonName(YEAR_PLAN_IMPORT.expectedCreatorName)
    );
}

function assertYearPlanImportActor(actor) {
    if (!canImportYearPlan(actor)) {
        throw importError(`Импорт графика доступен только в активной SSO-сессии пользователя «${YEAR_PLAN_IMPORT.expectedCreatorName}».`, 403);
    }
}

function parseCsvSnapshot(csv) {
    if (typeof csv !== 'string' || !csv.trim()) throw importError('Загрузите непустой CSV-снимок вкладки 26-27.');
    const rows = [];
    let row = [];
    let value = '';
    let quoted = false;
    for (let index = 0; index < csv.length; index += 1) {
        const char = csv[index];
        if (quoted) {
            if (char === '"' && csv[index + 1] === '"') {
                value += '"';
                index += 1;
            } else if (char === '"') {
                quoted = false;
            } else {
                value += char;
            }
            continue;
        }
        if (char === '"') {
            if (value) throw importError('CSV содержит некорректную кавычку. Экспортируйте вкладку заново из Google Sheets.');
            quoted = true;
        } else if (char === ',') {
            row.push(value);
            value = '';
        } else if (char === '\n') {
            row.push(value.replace(/\r$/, ''));
            rows.push(row);
            row = [];
            value = '';
        } else {
            value += char;
        }
    }
    if (quoted) throw importError('CSV содержит незакрытую кавычку. Экспортируйте вкладку заново из Google Sheets.');
    if (value || row.length) {
        row.push(value.replace(/\r$/, ''));
        rows.push(row);
    }
    if (rows[0]?.[0]?.charCodeAt(0) === 0xFEFF) rows[0][0] = rows[0][0].slice(1);
    return rows.filter((cells) => cells.some((cell) => String(cell || '').length));
}

function sourceDateToIso(value) {
    const match = normalizedText(value).toLocaleLowerCase('ru-RU').match(/^(?:[а-яё]{2}\s+)?(\d{1,2})\s+([а-яё]+)$/u);
    if (!match) return null;
    const monthNumbers = {
        января: 1, февраля: 2, марта: 3, апреля: 4, мая: 5, июня: 6,
        июля: 7, августа: 8, сентября: 9, октября: 10, ноября: 11, декабря: 12
    };
    const day = Number(match[1]);
    const month = monthNumbers[match[2]];
    if (!month || day < 1 || day > 31) return null;
    const year = month >= 8 ? 2026 : 2027;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function validateYearPlanSnapshot(rows, fileName) {
    if (!/26[-–—]27/u.test(String(fileName || ''))) throw importError('Имя CSV должно содержать «26-27», чтобы исключить импорт другой вкладки.');
    const header = rows[0];
    if (!header || YEAR_PLAN_HEADER.some((expected, index) => normalizedText(header[index]) !== expected)) {
        throw importError('CSV не похож на экспорт вкладки «26-27»: не совпадает строка заголовков.');
    }
}

function sourceDescription({ hash, sourceRows, sourceColumns, comment, note }) {
    const provenance = `Импорт: ${YEAR_PLAN_IMPORT.sourceName}/${YEAR_PLAN_IMPORT.sheetName}; SHA-256=${hash}; строка CSV ${sourceRows.join(', ')}; колонки ${sourceColumns.join(', ')}`;
    if (note) return `${provenance}\nСлужебная заметка: ${note}`;
    return comment ? `${provenance}\nКомментарий: ${comment}` : provenance;
}

function yearPlanImportMarker(snapshotHash) {
    return `Импорт: ${YEAR_PLAN_IMPORT.sourceName}/${YEAR_PLAN_IMPORT.sheetName}; SHA-256=${snapshotHash};`;
}

export function buildYearPlanImportRecords(csv, fileName = '26-27.csv') {
    const rows = parseCsvSnapshot(csv);
    validateYearPlanSnapshot(rows, fileName);
    const snapshotHash = crypto.createHash('sha256').update(csv, 'utf8').digest('hex');
    const grouped = new Map();
    const records = [];

    for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
        const row = rows[rowIndex];
        const sourceDate = sourceDateToIso(row[1]);
        if (!sourceDate || sourceDate < YEAR_PLAN_IMPORT.startDate) continue;
        const sourceRow = rowIndex + 1;
        const comment = String(row[6] || '').trim();
        const populatedColumns = YEAR_PLAN_SOURCE_COLUMNS
            .map((column) => ({ ...column, title: String(row[column.index] || '').trim() }))
            .filter((column) => column.title);

        if (!populatedColumns.length && comment) {
            records.push({
                title: `Служебная заметка — ${sourceDate.split('-').reverse().join('.')}`,
                description: sourceDescription({ hash: snapshotHash, sourceRows: [sourceRow], sourceColumns: ['комментарии'], note: comment }),
                sourceRows: [sourceRow],
                sourceColumns: ['комментарии'],
                sourceValues: [{ column: 'комментарии', value: comment }],
                sourceDate,
                audienceAll: true,
                grades: []
            });
            continue;
        }

        for (const column of populatedColumns) {
            const key = `${sourceDate}\u0000${column.title}`;
            const record = grouped.get(key) || {
                title: column.title,
                description: null,
                sourceRows: [sourceRow],
                sourceColumns: [],
                sourceValues: comment ? [{ column: 'комментарии', value: comment }] : [],
                sourceDate,
                audienceAll: false,
                grades: [],
                comment
            };
            if (!record.sourceRows.includes(sourceRow)) record.sourceRows.push(sourceRow);
            if (!record.sourceColumns.includes(column.label)) record.sourceColumns.push(column.label);
            record.sourceValues.push({ column: column.label, value: column.title });
            record.grades.push(...column.grades);
            grouped.set(key, record);
        }
    }

    for (const record of grouped.values()) {
        record.grades = [...new Set(record.grades)].sort((left, right) => left - right);
        record.audienceAll = record.sourceColumns.length === YEAR_PLAN_SOURCE_COLUMNS.length;
        record.description = sourceDescription({
            hash: snapshotHash,
            sourceRows: record.sourceRows,
            sourceColumns: record.sourceColumns,
            comment: record.comment
        });
        delete record.comment;
        records.push(record);
    }
    if (!records.length) throw importError(`В CSV нет записей начиная с ${YEAR_PLAN_IMPORT.startDate.split('-').reverse().join('.')}.`);
    return { snapshotHash, records };
}

function importPreviewSignature(actorId, snapshotHash, expiresAt) {
    const secret = process.env.AUTH_SESSION_SECRET || process.env.JWT_SECRET;
    if (!secret) throw importError('Не настроен секрет для подтверждения импорта.', 503);
    return crypto.createHmac('sha256', secret).update(`${actorId}:${snapshotHash}:${expiresAt}`).digest('base64url');
}

function createImportPreviewToken(actorId, snapshotHash) {
    const expiresAt = Math.floor(Date.now() / 1000) + YEAR_PLAN_IMPORT.previewTtlSeconds;
    return { expiresAt, signature: importPreviewSignature(actorId, snapshotHash, expiresAt) };
}

function verifyImportPreviewToken(actorId, snapshotHash, expiresAt, signature) {
    if (!Number.isInteger(Number(expiresAt)) || Number(expiresAt) < Math.floor(Date.now() / 1000)) {
        throw importError('Срок действия предварительного просмотра истёк. Загрузите CSV повторно.');
    }
    const expected = importPreviewSignature(actorId, snapshotHash, Number(expiresAt));
    const actual = String(signature || '');
    if (!actual || actual.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
        throw importError('Подтверждение не соответствует проверенному CSV-снимку.', 403);
    }
}

function userNameMap(people) {
    return new Map(people.map((person) => [Number(person.id), person]));
}

function parallelFromName(name) {
    const match = String(name || '').trim().match(/^(\d+)/);
    return match ? match[1] : '';
}

function eventAudienceIds(event) {
    return parseIdList(event.target_audience_id);
}

async function enrichEvents(events) {
    if (!events.length) return [];
    const ids = new Set();
    for (const event of events) {
        ids.add(Number(event.created_by));
        if (event.review_author_id) ids.add(Number(event.review_author_id));
        parseIdList(event.responsible_ids).forEach((id) => ids.add(id));
        if (event.target_audience_type === 'specific_users') eventAudienceIds(event).forEach((id) => ids.add(id));
    }
    const people = userNameMap(await getActiveUsersByIds([...ids]));
    const kafIds = new Set();
    for (const event of events) {
        if (event.target_audience_type === 'class' || event.target_audience_type === 'department') {
            const id = Number(event.target_audience_id);
            if (id) kafIds.add(id);
        }
        if (event.target_audience_type === 'multiple_classes') eventAudienceIds(event).forEach((id) => kafIds.add(id));
    }
    const kafs = await Promise.all([...kafIds].map((id) => getKafById(id)));
    const kafById = new Map(kafs.filter(Boolean).map((kaf) => [kaf.id, kaf]));
    return events.map((event) => {
        const responsible = parseIdList(event.responsible_ids).map((id) => people.get(id)?.name).filter(Boolean);
        const creator = people.get(Number(event.created_by));
        const reviewer = people.get(Number(event.review_author_id));
        let audience_name = '';
        if (event.target_audience_type === 'class' || event.target_audience_type === 'department') audience_name = kafById.get(Number(event.target_audience_id))?.name || '';
        if (event.target_audience_type === 'multiple_classes') audience_name = eventAudienceIds(event).map((id) => kafById.get(id)?.name).filter(Boolean).join(', ');
        if (event.target_audience_type === 'specific_users') audience_name = eventAudienceIds(event).map((id) => people.get(id)?.name).filter(Boolean).join(', ');
        return {
            ...event,
            creator_name: creator?.name || `Пользователь #${event.created_by}`,
            reviewer_name: reviewer?.name || null,
            responsible_names: responsible,
            audience_name
        };
    });
}

async function getEvent(eventId, assignedAdminId = null) {
    const id = Number(eventId);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const approvalColumn = assignedAdminId == null ? '' : `,
           (SELECT ea.id FROM event_approvals ea
             WHERE ea.event_id = e.id AND ea.user_id = ? AND ea.role_type = 'admin' AND ea.status = 'pending')
            AS assigned_approval_id`;
    const [rows] = await pool.query(`
        SELECT e.*, et.name AS type_name${approvalColumn}
          FROM events e
          LEFT JOIN event_types et ON et.id = e.event_type_id
         WHERE e.id = ?
         LIMIT 1
    `, assignedAdminId == null ? [id] : [assignedAdminId, id]);
    return rows[0] || null;
}

const assignedPendingJoin = `
    JOIN event_approvals a ON a.event_id = e.id
    WHERE e.status = 'WAITING_ADMIN' AND a.user_id = ? AND a.role_type = 'admin' AND a.status = 'pending'`;

async function assignedPendingCount(actor) {
    if (actor.type !== 5 || !actor.permissions?.moderate_event) return 0;
    const [[row]] = await pool.query(`SELECT COUNT(*) AS count FROM events e ${assignedPendingJoin}`, [actor.id]);
    return Number(row?.count || 0);
}

async function getAssignedPendingEvents(actorId) {
    const [rows] = await pool.query(`
        SELECT e.*, et.name AS type_name, a.id AS assigned_approval_id,
               (SELECT COUNT(*) FROM event_participants ep WHERE ep.event_id = e.id) AS participants_count
          FROM events e LEFT JOIN event_types et ON et.id = e.event_type_id
          ${assignedPendingJoin}
         ORDER BY e.start_datetime ASC, e.id DESC
    `, [actorId]);
    return enrichEvents(rows.map(row => ({ ...row, can_approve_assigned: true })));
}

async function getEvents(where = '', params = []) {
    const [rows] = await pool.query(`
        SELECT e.*, et.name AS type_name,
               (SELECT COUNT(*) FROM event_participants ep WHERE ep.event_id = e.id) AS participants_count
          FROM events e
          LEFT JOIN event_types et ON et.id = e.event_type_id
          ${where}
         ORDER BY e.start_datetime ASC, e.id DESC
    `, params);
    return enrichEvents(rows);
}

export async function eventVisibleTo(event, actor, children = null) {
    if (actor.type === 5 || sameUserId(event.created_by, actor.id)) return true;
    if (Number(event.is_admin_event)) return false;
    if (!visibleStatuses.has(event.status) || (event.status === 'CANCELED' && !Number(event.approved_by))) return false;
    if (STAFF_ROLE_IDS.includes(actor.type) && eventHasResponsible(event, actor)) return true;
    if (actor.type !== 6) return eventTargetsPeople(event, [actor]);
    const family = children ?? await getChildrenForParent(actor.id);
    return eventTargetsPeople(event, event.target_audience_type === 'specific_users' ? [actor, ...family] : family);
}

function eventHasResponsible(event, actor) {
    return parseIdList(event.responsible_ids).some((id) => sameUserId(id, actor.id));
}

function canReviewEvent(event, actor) {
    return event.status === 'COMPLETED' && (actor.type === 5 || sameUserId(event.created_by, actor.id)
        || (STAFF_ROLE_IDS.includes(actor.type) && eventHasResponsible(event, actor)));
}

function eventForViewer(event, actor, { child = null, canApprove = false } = {}) {
    const canSeeInvitees = !child && (canApprove || actor.type === 5 || sameUserId(event.created_by, actor.id));
    if (event.target_audience_type !== 'specific_users' || canSeeInvitees) return event;
    return { ...event, target_audience_id: null, audience_name: '' };
}

function eventTargetsPeople(event, targets) {
    if (event.target_audience_type === 'all') return true;
    if (event.target_audience_type === 'specific_users') return eventAudienceIds(event).some((id) => targets.some((target) => sameUserId(target.id, id)));
    if (['class', 'department'].includes(event.target_audience_type)) return targets.some((target) => sameUserId(target.kaf, event.target_audience_id));
    if (event.target_audience_type === 'multiple_classes') return eventAudienceIds(event).some((id) => targets.some((target) => Number(target.kaf) === id));
    if (event.target_audience_type === 'parallel') return targets.some((target) => parallelFromName(target.kaf_name) === String(event.target_audience_id));
    return false;
}

function hasParentRole(actor) {
    return actor.type === 6 || actor.roles?.includes(6);
}

async function loadSelectedChild(req, res, next) {
    const value = req.query.child_id;
    if (value === undefined) return next();
    res.set('Cache-Control', 'private, no-store');
    if (!validChildQuery(value)) return res.status(400).send('Некорректный идентификатор ребёнка');
    const actor = user(req);
    const children = hasParentRole(actor) ? await getChildrenForParent(actor.id) : [];
    req.calendarChild = children.find(child => child.id === Number(value));
    if (!req.calendarChild) return res.status(403).send('Нет доступа к календарю этого ребёнка');
    return next();
}

async function registeredEventIds(people) {
    const userIds = people.map((person) => Number(person.id));
    if (!userIds.length) return new Set();
    const [rows] = await pool.query(`SELECT DISTINCT event_id FROM event_participants
        WHERE user_id IN (${userIds.map(() => '?').join(',')})`, userIds);
    return new Set(rows.map((row) => Number(row.event_id)));
}

function isPersonalEvent(event, people, registered) {
    return registered.has(Number(event.id)) || (event.target_audience_type !== 'all' && eventTargetsPeople(event, people));
}

async function selectedChildEvents(child, { personalOnly = false } = {}) {
    const people = [child];
    const [events, registered] = await Promise.all([
        getEvents("WHERE e.status = 'APPROVED' AND COALESCE(e.is_admin_event, 0) = 0"),
        registeredEventIds(people)
    ]);
    return events.filter((event) => personalOnly ? isPersonalEvent(event, people, registered)
        : eventTargetsPeople(event, people) || registered.has(Number(event.id)));
}

async function visibleEventsFor(actor, { includeArchived = false, children = null } = {}) {
    const events = await getEvents();
    const family = children ?? (actor.type === 6 ? await getChildrenForParent(actor.id) : null);
    const filtered = [];
    for (const event of events) {
        if (!includeArchived && archivedEventStatuses.has(event.status) && actor.type !== 5 && !sameUserId(event.created_by, actor.id)) continue;
        if (await eventVisibleTo(event, actor, family)) filtered.push(event);
    }
    return filtered;
}

const archivedEventStatuses = new Set(['REJECTED', 'CANCELED', 'COMPLETED']);

function normalizedEventStatus(value) {
    const status = String(value || 'all').toUpperCase();
    if (status === 'WAITING') return 'WAITING_ADMIN';
    return ['APPROVED', 'WAITING_ADMIN', 'REJECTED', 'CANCELED', 'COMPLETED', 'DRAFT', 'all'].includes(status) ? status : 'all';
}

async function participantsByEvent(eventIds) {
    if (!eventIds.length) return new Map();
    const [rows] = await pool.query(
        `SELECT event_id, user_id FROM event_participants WHERE event_id IN (${eventIds.map(() => '?').join(',')})`,
        eventIds
    );
    const result = new Map();
    for (const row of rows) result.set(Number(row.event_id), [...(result.get(Number(row.event_id)) || []), Number(row.user_id)]);
    return result;
}

export async function workspaceEventsFor(actor, query = {}, child = null) {
    const view = normalizeWorkspaceView(query.view || query.scope || 'calendar', actor);
    const scope = child ? 'selected-child' : workspaceScopeForView(view);
    const status = normalizedEventStatus(query.status);
    const needsArchive = ['archive', 'reviews'].includes(scope) || archivedEventStatuses.has(status);
    const personalOnly = query.audience === 'mine' && (scope === 'all' || scope === 'selected-child');
    const children = !child && (actor.type === 6 || personalOnly && hasParentRole(actor))
        ? await getChildrenForParent(actor.id) : null;
    let events;
    if (scope === 'moderation') {
        events = actor.type === 5 ? await getAssignedPendingEvents(actor.id) : [];
    } else if (child) {
        events = await selectedChildEvents(child, { personalOnly });
    } else {
        events = await visibleEventsFor(actor, { includeArchived: needsArchive, children });
    }

    if (!child && personalOnly && events.length) {
        const people = [actor, ...(children || [])];
        const registered = await registeredEventIds(people);
        events = events.filter((event) => isPersonalEvent(event, people, registered));
    }

    if (scope === 'archive') {
        events = events.filter((event) => archivedEventStatuses.has(event.status));
    } else if (scope === 'reviews') {
        events = events.filter((event) => event.review_text);
    } else if (scope === 'mine') {
        if ([1, 6].includes(actor.type)) {
            const registered = await registeredEventIds(actor.type === 6 ? children : [actor]);
            events = events.filter((event) => registered.has(Number(event.id)) || (actor.type === 1 && sameUserId(event.created_by, actor.id)));
        } else {
            events = events.filter((event) => sameUserId(event.created_by, actor.id));
        }
    } else if (scope === 'children') {
        if (actor.type !== 6) return [];
        const participants = await participantsByEvent(events.map((event) => event.id));
        events = events.map((event) => {
            const registered = participants.get(Number(event.id)) || [];
            const names = children.filter((person) => registered.includes(person.id)
                || (event.target_audience_type !== 'all' && eventTargetsPeople(event, [person]))).map((person) => person.name);
            return { ...event, child_name: names.join(', ') || null };
        });
    }

    const typeId = Number(query.type);
    const search = String(query.search || '').trim().toLocaleLowerCase('ru-RU');
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(query.from || '')) ? `${query.from}T00:00:00` : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(query.to || '')) ? `${query.to}T23:59:59` : null;
    const includeOverlaps = query.range === 'overlap';
    const filtered = events.map((event) => eventForViewer(event, actor, { child })).filter((event) => {
        if (status !== 'all' && event.status !== status) return false;
        if (Number.isSafeInteger(typeId) && typeId > 0 && Number(event.event_type_id) !== typeId) return false;
        const start = eventWallTime(event.start_datetime);
        const end = includeOverlaps ? eventWallTime(event.end_datetime) || start : start;
        if (from && (includeOverlaps ? end <= from && start < from : start < from)) return false;
        if (to && start > to) return false;
        if (search) return [event.title, event.description, event.location, event.type_name, event.creator_name, event.audience_name]
            .some((value) => String(value || '').toLocaleLowerCase('ru-RU').includes(search));
        return true;
    });
    const sort = String(query.sort || 'start_asc');
    return filtered.sort((left, right) => {
        if (sort === 'title') return String(left.title).localeCompare(String(right.title), 'ru');
        const comparison = eventWallTime(left.start_datetime).localeCompare(eventWallTime(right.start_datetime));
        return sort === 'start_desc' ? -comparison : comparison;
    });
}

export async function workspaceEventPageFor(actor, query = {}, child = null) {
    const items = await workspaceEventsFor(actor, query, child);
    const requestedSize = Number(query.page_size);
    const requestedPage = Number(query.page);
    const pageSize = Number.isSafeInteger(requestedSize) && requestedSize > 0 ? Math.min(requestedSize, 100) : 24;
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const start = (page - 1) * pageSize;
    const counts = items.reduce((result, event) => {
        result.all += 1;
        result[event.status] = (result[event.status] || 0) + 1;
        return result;
    }, { all: 0 });
    return {
        items: items.slice(start, start + pageSize),
        total: items.length,
        page,
        page_size: pageSize,
        counts,
        range: { from: String(query.from || ''), to: String(query.to || '') }
    };
}

function safeEqualText(left, right) {
    const a = Buffer.from(String(left || ''));
    const b = Buffer.from(String(right || ''));
    return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

const moscowDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

function moscowDateParts(date = new Date()) {
    const parts = moscowDateTimeFormatter.formatToParts(date);
    return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

function moscowSqlDateTime(date = new Date()) {
    const part = moscowDateParts(date);
    return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}:${part.second}`;
}

function eventWallTime(value) {
    if (value instanceof Date) return Number.isNaN(value.valueOf()) ? '' : moscowSqlDateTime(value).replace(' ', 'T');
    return String(value || '').replace(' ', 'T');
}

export function nextGoogleSyncAt(intervalMinutes, dailyTime = null, now = new Date()) {
    if (Number(intervalMinutes) !== 1440 || !/^\d{2}:\d{2}$/.test(String(dailyTime || ''))) {
        return moscowSqlDateTime(new Date(now.getTime() + Number(intervalMinutes) * 60_000));
    }
    const part = moscowDateParts(now);
    const candidate = new Date(`${part.year}-${part.month}-${part.day}T${dailyTime}:00+03:00`);
    if (candidate.getTime() <= now.getTime()) candidate.setUTCDate(candidate.getUTCDate() + 1);
    return moscowSqlDateTime(candidate);
}

export function googleEventDateTime(value) {
    const normalized = eventWallTime(value);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized)) throw new Error('Некорректное время события для Google Calendar');
    return `${normalized}+03:00`;
}

function googleCalendarOrigin() {
    for (const value of [process.env.GOOGLE_OAUTH_CALLBACK_URL, process.env.SSO_CALLBACK_URL]) {
        try { return new URL(value).origin; } catch { /* try the next configured callback */ }
    }
    return '';
}

function googleOAuthCookieOptions() {
    return {
        path: '/',
        httpOnly: true,
        secure: process.env.NODE_ENV !== 'development',
        sameSite: 'lax',
        maxAge: 10 * 60 * 1_000
    };
}

function signGoogleOAuthState(payload) {
    const secret = String(process.env.AUTH_SESSION_SECRET || '');
    if (!secret) throw new Error('Авторизация Calendar не настроена');
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = crypto.createHmac('sha256', secret).update(`google-oauth:${body}`).digest('base64url');
    return `${body}.${signature}`;
}

function readGoogleOAuthState(value) {
    const [body, signature, ...extra] = String(value || '').split('.');
    const secret = String(process.env.AUTH_SESSION_SECRET || '');
    if (!body || !signature || extra.length || !secret) return null;
    const expected = crypto.createHmac('sha256', secret).update(`google-oauth:${body}`).digest('base64url');
    if (!safeEqualText(signature, expected)) return null;
    try {
        const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        if (!payload?.state || !payload?.codeVerifier || !Number(payload?.uid) || Number(payload?.exp) <= Math.floor(Date.now() / 1_000)) return null;
        return payload;
    } catch { return null; }
}

function requireSameOrigin(req, res, next) {
    const origin = String(req.get('origin') || '');
    const expected = `${req.protocol}://${req.get('host')}`;
    if (!origin || origin !== expected) return apiError(res, 403, 'Запрос должен быть выполнен из Calendar');
    next();
}

function googleConnectionPublic(connection, subjects = [], runs = []) {
    if (!connection) return { configured: googleCalendarConfigured(), connection: null, runs: [] };
    const calendarURL = connection.calendar_id
        ? `https://calendar.google.com/calendar/u/0/r?cid=${encodeURIComponent(connection.calendar_id)}`
        : null;
    return {
        configured: googleCalendarConfigured(),
        connection: {
            id: Number(connection.id),
            status: connection.status,
            account_email: connection.google_email,
            calendar_name: connection.calendar_name,
            calendar_url: calendarURL,
            token_present: Boolean(connection.refresh_token_ciphertext),
            schedule: {
                interval_minutes: Number(connection.sync_interval_minutes),
                daily_time: connection.daily_sync_time ? String(connection.daily_sync_time).slice(0, 5) : null,
                time_zone: connection.time_zone
            },
            selected_subject_ids: subjects.map((subject) => Number(subject.subject_user_id)),
            last_sync_at: connection.last_sync_at,
            last_sync_started_at: connection.last_sync_started_at,
            next_sync_at: connection.next_sync_at,
            last_error: connection.last_error_message || null,
            last_error_code: connection.last_error_code || null
        },
        runs: runs.map((run) => ({
            id: Number(run.id), trigger_type: run.trigger_type, status: run.status,
            started_at: run.started_at, finished_at: run.finished_at,
            created_count: Number(run.created_count), updated_count: Number(run.updated_count),
            canceled_count: Number(run.canceled_count), skipped_count: Number(run.skipped_count),
            error_message: run.error_message || null
        }))
    };
}

async function currentGoogleConnection(userId) {
    const [rows] = await pool.query(`
        SELECT * FROM google_calendar_connections
         WHERE user_id = ?
         ORDER BY (status <> 'disconnected') DESC, id DESC
         LIMIT 1
    `, [Number(userId)]);
    return rows[0] || null;
}

async function googleConnectionSubjects(connectionId) {
    const [rows] = await pool.query(`
        SELECT subject_user_id FROM google_calendar_connection_subjects
         WHERE connection_id = ? ORDER BY subject_user_id
    `, [Number(connectionId)]);
    return rows;
}

async function googleConnectionRuns(connectionId) {
    if (!connectionId) return [];
    const [rows] = await pool.query(`
        SELECT id, trigger_type, status, started_at, finished_at, created_count, updated_count, canceled_count, skipped_count, error_message
          FROM google_calendar_sync_runs
         WHERE connection_id = ?
         ORDER BY id DESC LIMIT 10
    `, [Number(connectionId)]);
    return rows;
}

async function googleConnectionWorkspace(actor) {
    if (!googleCalendarConfigured()) {
        const children = actor.type === 6 ? await getChildrenForParent(actor.id) : [];
        return { configured: false, connection: null, runs: [], children: children.map((child) => ({ id: child.id, name: child.name, class_name: child.kaf_name || '' })) };
    }
    const connection = await currentGoogleConnection(actor.id);
    const [subjects, runs, children] = await Promise.all([
        connection ? googleConnectionSubjects(connection.id) : [],
        connection ? googleConnectionRuns(connection.id) : [],
        actor.type === 6 ? getChildrenForParent(actor.id) : []
    ]);
    return {
        ...googleConnectionPublic(connection, subjects, runs),
        children: children.map((child) => ({ id: child.id, name: child.name, class_name: child.kaf_name || '' }))
    };
}

function audienceMatchesGoogleSubject(event, subject) {
    const audienceIds = eventAudienceIds(event);
    if (event.target_audience_type === 'all') return true;
    if (event.target_audience_type === 'specific_users') return audienceIds.some((id) => sameUserId(id, subject.id));
    if (event.target_audience_type === 'class' || event.target_audience_type === 'department') return Number(subject.kaf) === Number(event.target_audience_id);
    if (event.target_audience_type === 'multiple_classes') return audienceIds.some((id) => Number(subject.kaf) === id);
    if (event.target_audience_type === 'parallel') return parallelFromName(subject.kaf_name) === String(event.target_audience_id);
    return false;
}

export function googleSyncEligibility(event, owner, subjects, participantIds = []) {
    if (!owner || !subjects?.length) return null;
    if (event.status && event.status !== 'APPROVED') return null;
    if (Number(event.is_admin_event)) {
        const assignedAdmin = owner.type === 5 && parseIdList(event.responsible_ids).some((id) => sameUserId(id, owner.id));
        return assignedAdmin ? { subjectNames: [owner.name] } : null;
    }
    const participants = new Set(participantIds.map(Number));
    const matchingSubjects = subjects.filter((subject) => Number(event.is_registration_enabled)
        ? participants.has(Number(subject.id))
        : participants.has(Number(subject.id)) || audienceMatchesGoogleSubject(event, subject));
    if (!matchingSubjects.length) return null;
    return {
        subjectNames: [...new Set(matchingSubjects.map((subject) => subject.name))]
    };
}

async function subjectsForGoogleConnection(connection) {
    const owner = await getActiveUserById(connection.user_id);
    if (!owner) return { owner: null, subjects: [] };
    if (owner.type !== 6) return { owner, subjects: [owner] };
    const [selectedRows, children] = await Promise.all([googleConnectionSubjects(connection.id), getChildrenForParent(owner.id)]);
    const selected = new Set(selectedRows.map((row) => Number(row.subject_user_id)));
    return { owner, subjects: children.filter((child) => selected.has(Number(child.id))) };
}

async function eligibleGoogleEvents(connection) {
    const { owner, subjects } = await subjectsForGoogleConnection(connection);
    if (!owner || !subjects.length) return [];
    const now = moscowSqlDateTime();
    const [events] = await pool.query(`
        SELECT e.* FROM events e
         WHERE e.status = 'APPROVED'
           AND e.end_datetime >= ?
         ORDER BY e.start_datetime ASC, e.id ASC
    `, [now]);
    if (!events.length) return [];
    const [participantRows] = await pool.query(
        `SELECT event_id, user_id FROM event_participants WHERE event_id IN (${events.map(() => '?').join(',')})`,
        events.map((event) => event.id)
    );
    const participantIds = new Map();
    for (const row of participantRows) participantIds.set(Number(row.event_id), [...(participantIds.get(Number(row.event_id)) || []), Number(row.user_id)]);
    return events.flatMap((event) => {
        const eligibility = googleSyncEligibility(event, owner, subjects, participantIds.get(Number(event.id)) || []);
        return eligibility ? [{ event, subjectNames: eligibility.subjectNames }] : [];
    });
}

function googleEventPayload(event, connectionId, subjectNames = [], { canceled = false } = {}) {
    const origin = googleCalendarOrigin();
    const sourceURL = origin ? `${origin}/?event=${encodeURIComponent(event.id)}` : '';
    const description = [
        canceled ? 'Мероприятие отменено или больше недоступно для участника.' : String(event.description || '').trim(),
        subjectNames.length > 1 ? `Участники: ${subjectNames.join(', ')}` : '',
        sourceURL ? `Источник: ${sourceURL}` : ''
    ].filter(Boolean).join('\n\n');
    return {
        summary: `${canceled ? 'Отменено — ' : ''}${event.title}`.slice(0, 1024),
        description: description.slice(0, 8_000),
        location: event.location || '',
        start: { dateTime: googleEventDateTime(event.start_datetime), timeZone: 'Europe/Moscow' },
        end: { dateTime: googleEventDateTime(event.end_datetime), timeZone: 'Europe/Moscow' },
        status: 'confirmed',
        transparency: canceled ? 'transparent' : 'opaque',
        colorId: canceled ? '11' : '10',
        extendedProperties: {
            private: {
                'calendar.source': 'school-calendar',
                'calendar.event_id': String(event.id),
                'calendar.connection_id': String(connectionId)
            }
        }
    };
}

function googlePayloadHash(payload) {
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function upsertGoogleEventLink(connectionId, eventId, googleEventId, payloadHash, state, errorMessage = null) {
    await pool.query(`
        INSERT INTO google_calendar_event_links (connection_id, event_id, google_event_id, payload_hash, state, last_synced_at, last_error_message)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE google_event_id = VALUES(google_event_id), payload_hash = VALUES(payload_hash), state = VALUES(state), last_synced_at = VALUES(last_synced_at), last_error_message = VALUES(last_error_message)
    `, [connectionId, eventId, googleEventId, payloadHash, state, moscowSqlDateTime(), errorMessage]);
}

async function markGoogleEventCanceled(calendar, connection, link, event) {
    const payload = googleEventPayload(event, connection.id, [], { canceled: true });
    try {
        await calendar.events.patch({ calendarId: connection.calendar_id, eventId: link.google_event_id, requestBody: payload });
        await upsertGoogleEventLink(connection.id, event.id, link.google_event_id, googlePayloadHash(payload), 'canceled');
        return true;
    } catch (error) {
        if (Number(error?.code || error?.response?.status) === 404) {
            await upsertGoogleEventLink(connection.id, event.id, link.google_event_id, googlePayloadHash(payload), 'canceled');
            return true;
        }
        throw error;
    }
}

async function syncGoogleCalendarConnection(connectionId, triggerType = 'schedule') {
    if (!googleCalendarConfigured() || googleSyncInFlight.has(Number(connectionId))) return null;
    const id = Number(connectionId);
    const now = moscowSqlDateTime();
    const lockUntil = moscowSqlDateTime(new Date(Date.now() + 15 * 60_000));
    const [claim] = await pool.query(`
        UPDATE google_calendar_connections
           SET sync_lock_until = ?, sync_requested_at = NULL, last_sync_started_at = ?
         WHERE id = ? AND status = 'active'
           AND (sync_lock_until IS NULL OR sync_lock_until < ?)
    `, [lockUntil, now, id, now]);
    if (claim.affectedRows !== 1) return null;
    googleSyncInFlight.add(id);
    let runId = null;
    let connection = null;
    const summary = { created: 0, updated: 0, canceled: 0, skipped: 0 };
    try {
        const [connections] = await pool.query('SELECT * FROM google_calendar_connections WHERE id = ? LIMIT 1', [id]);
        connection = connections[0];
        if (!connection?.refresh_token_ciphertext) throw new Error('Подключение Google Calendar не содержит refresh token');
        const [run] = await pool.query(
            "INSERT INTO google_calendar_sync_runs (connection_id, trigger_type, status) VALUES (?, ?, 'running')",
            [id, triggerType]
        );
        runId = run.insertId;
        const refreshToken = decryptGoogleRefreshToken(connection);
        const calendar = googleCalendarClient(refreshToken);
        const candidates = await eligibleGoogleEvents(connection);
        const [links] = await pool.query('SELECT * FROM google_calendar_event_links WHERE connection_id = ?', [id]);
        const linksByEvent = new Map(links.map((link) => [Number(link.event_id), link]));
        const candidateIds = new Set(candidates.map(({ event }) => Number(event.id)));

        for (const { event, subjectNames } of candidates) {
            const payload = googleEventPayload(event, id, subjectNames);
            const payloadHash = googlePayloadHash(payload);
            const link = linksByEvent.get(Number(event.id));
            if (link?.state === 'synced' && link.payload_hash === payloadHash) {
                summary.skipped += 1;
                continue;
            }
            let googleEventId = link?.state === 'orphaned' ? null : link?.google_event_id;
            try {
                if (googleEventId) {
                    await calendar.events.patch({ calendarId: connection.calendar_id, eventId: googleEventId, requestBody: payload });
                    summary.updated += 1;
                } else {
                    const { data } = await calendar.events.insert({ calendarId: connection.calendar_id, requestBody: payload });
                    if (!data.id) throw new Error('Google Calendar did not return an event id');
                    googleEventId = data.id;
                    summary.created += 1;
                }
            } catch (error) {
                if (googleEventId && Number(error?.code || error?.response?.status) === 404) {
                    const { data } = await calendar.events.insert({ calendarId: connection.calendar_id, requestBody: payload });
                    if (!data.id) throw new Error('Google Calendar did not return an event id');
                    googleEventId = data.id;
                    summary.created += 1;
                } else throw error;
            }
            await upsertGoogleEventLink(id, event.id, googleEventId, payloadHash, 'synced');
        }

        const staleLinks = links.filter((link) => !candidateIds.has(Number(link.event_id)) && !['canceled', 'orphaned'].includes(link.state));
        if (staleLinks.length) {
            const [events] = await pool.query(`
                SELECT * FROM events WHERE id IN (${staleLinks.map(() => '?').join(',')})
            `, staleLinks.map((link) => link.event_id));
            const eventsById = new Map(events.map((event) => [Number(event.id), event]));
            for (const link of staleLinks) {
                const event = eventsById.get(Number(link.event_id));
                if (!event || event.status === 'COMPLETED' || eventWallTime(event.end_datetime) < now.replace(' ', 'T')) continue;
                if (await markGoogleEventCanceled(calendar, connection, link, event)) summary.canceled += 1;
            }
        }

        const nextSync = nextGoogleSyncAt(connection.sync_interval_minutes, connection.daily_sync_time?.slice(0, 5));
        await pool.query(`
            UPDATE google_calendar_connections
               SET status = 'active', next_sync_at = ?, sync_lock_until = NULL,
                   last_sync_at = ?, last_error_code = NULL, last_error_message = NULL, retry_count = 0
             WHERE id = ? AND status = 'active' AND sync_lock_until = ?
        `, [nextSync, moscowSqlDateTime(), id, lockUntil]);
        await pool.query(`
            UPDATE google_calendar_sync_runs
               SET status = 'success', finished_at = ?, created_count = ?, updated_count = ?, canceled_count = ?, skipped_count = ?
             WHERE id = ?
        `, [moscowSqlDateTime(), summary.created, summary.updated, summary.canceled, summary.skipped, runId]);
        return summary;
    } catch (error) {
        const detail = googleErrorDetails(error);
        const retryCount = Math.min(Number(connection?.retry_count || 0) + 1, 4);
        const retryDelayMinutes = [5, 15, 60, 360][retryCount - 1] || 360;
        const nextSync = moscowSqlDateTime(new Date(Date.now() + retryDelayMinutes * 60_000));
        const status = detail.needsReauth ? 'reauth_required' : detail.retryable ? 'active' : 'error';
        await pool.query(`
            UPDATE google_calendar_connections
               SET status = ?, sync_lock_until = NULL, next_sync_at = ?, retry_count = ?,
                   last_error_code = ?, last_error_message = ?
             WHERE id = ? AND status = 'active' AND sync_lock_until = ?
        `, [status, detail.retryable ? nextSync : null, retryCount, String(detail.status || 'google_error').slice(0, 64), detail.message, id, lockUntil]);
        if (runId) await pool.query(`
            UPDATE google_calendar_sync_runs
               SET status = ?, finished_at = ?, created_count = ?, updated_count = ?, canceled_count = ?, skipped_count = ?, error_code = ?, error_message = ?
             WHERE id = ?
        `, [summary.created || summary.updated || summary.canceled ? 'partial' : 'failed', moscowSqlDateTime(), summary.created, summary.updated, summary.canceled, summary.skipped, String(detail.status || 'google_error').slice(0, 64), detail.message, runId]);
        mlog('[ERROR]', 'Синхронизация Google Calendar', detail.message);
        if (triggerType === 'manual') return { failed: true, message: detail.message };
        return null;
    } finally {
        googleSyncInFlight.delete(id);
    }
}

async function runDueGoogleCalendarSyncs() {
    if (!googleCalendarConfigured()) return;
    try {
        const now = moscowSqlDateTime();
        const [rows] = await pool.query(`
            SELECT id, CASE WHEN sync_requested_at IS NULL THEN 'schedule' ELSE 'event_change' END AS trigger_type
              FROM google_calendar_connections
             WHERE status = 'active'
               AND (sync_lock_until IS NULL OR sync_lock_until < ?)
               AND (sync_requested_at IS NOT NULL OR (next_sync_at IS NOT NULL AND next_sync_at <= ?))
             ORDER BY sync_requested_at ASC, next_sync_at ASC
             LIMIT 10
        `, [now, now]);
        for (let index = 0; index < rows.length; index += 2) {
            await Promise.all(rows.slice(index, index + 2).map((row) => syncGoogleCalendarConnection(row.id, row.trigger_type)));
        }
    } catch (error) {
        mlog('[ERROR]', 'Планировщик Google Calendar', error.code || error.message);
    }
}

async function requestGoogleCalendarSyncForEventChange() {
    if (!googleCalendarConfigured()) return;
    try {
        await pool.query(`
            UPDATE google_calendar_connections
               SET sync_requested_at = COALESCE(sync_requested_at, ?)
             WHERE status = 'active'
        `, [moscowSqlDateTime()]);
    } catch (error) { mlog('[ERROR]', 'Постановка Google Calendar на сверку', error.code || error.message); }
}

async function requestGoogleCalendarSyncForParticipant(userId) {
    if (!googleCalendarConfigured()) return;
    try {
        await pool.query(`
            UPDATE google_calendar_connections connection
            LEFT JOIN google_calendar_connection_subjects subject ON subject.connection_id = connection.id
               SET connection.sync_requested_at = COALESCE(connection.sync_requested_at, ?)
             WHERE connection.status = 'active'
               AND (connection.user_id = ? OR subject.subject_user_id = ?)
        `, [moscowSqlDateTime(), Number(userId), Number(userId)]);
    } catch (error) { mlog('[ERROR]', 'Постановка участника Google Calendar на сверку', error.code || error.message); }
}

async function createNotification(userId, eventId, type, message) {
    try {
        await pool.query(
            'INSERT INTO notifications (user_id, event_id, type, message) VALUES (?, ?, ?, ?)',
            [Number(userId), eventId ? Number(eventId) : null, type, message]
        );
    } catch (error) {
        mlog('[ERROR]', 'Не удалось сохранить уведомление', error.code || error.message);
    }
}

async function notifyAdmins(eventId, type, message, exceptId = null) {
    try {
        const excluded = new Set([exceptId].flat().map(Number));
        const admins = await getCalendarAdmins();
        await Promise.all(admins.filter((admin) => !excluded.has(admin.id)).map((admin) => createNotification(admin.id, eventId, type, message)));
    } catch (error) {
        mlog('[ERROR]', 'Уведомление администраторов', error.code || 'directory_unavailable');
    }
}

async function formData() {
    const [types] = await pool.query('SELECT * FROM event_types ORDER BY name');
    const [subjects] = await pool.query('SELECT * FROM subjects ORDER BY name');
    const [classes, departments, users] = await Promise.all([listClasses(), listDepartments(), listActiveUsers()]);
    return { types, subjects, classes, departments, users };
}

async function normalizeEventInput(body, validationContext = null) {
    const title = String(body.title || '').trim();
    const description = String(body.description || '').trim() || null;
    if (!title || title.length > 100 || description?.length > 500) throw new Error('Проверьте название и описание мероприятия');
    const eventTypeId = Number(body.event_type_id);
    if (validationContext?.eventTypeIds) {
        if (!validationContext.eventTypeIds.has(eventTypeId)) throw new Error('Выберите существующий тип мероприятия');
    } else {
        const [eventTypes] = await pool.query('SELECT id FROM event_types WHERE id = ?', [eventTypeId]);
        if (!eventTypes.length) throw new Error('Выберите существующий тип мероприятия');
    }
    const subjectId = body.subject_id ? Number(body.subject_id) : null;
    if (subjectId) {
        if (validationContext?.subjectIds) {
            if (!validationContext.subjectIds.has(subjectId)) throw new Error('Выберите существующий предмет');
        } else {
            const [subjects] = await pool.query('SELECT id FROM subjects WHERE id = ?', [subjectId]);
            if (!subjects.length) throw new Error('Выберите существующий предмет');
        }
    }
    const start = toSqlDateTime(body.start_datetime, 'начала');
    const end = toSqlDateTime(body.end_datetime, 'окончания');
    if (start >= end) throw new Error('Дата начала должна быть раньше даты окончания');
    const audienceType = String(body.target_audience_type || '');
    if (!audienceTypes.has(audienceType)) throw new Error('Некорректная аудитория мероприятия');
    const rawAudience = audienceType === 'specific_users' || audienceType === 'multiple_classes' ? body.target_audience_ids : body.target_audience_id;
    let audienceId = null;
    if (audienceType === 'class') {
        const classId = Number(rawAudience);
        if (validationContext?.classIds ? !validationContext.classIds.has(classId) : !(await getKafById(classId, 1))) throw new Error('Выберите существующий класс');
        audienceId = String(classId);
    } else if (audienceType === 'department') {
        const kaf = await getKafById(rawAudience, 2);
        if (!kaf) throw new Error('Выберите существующую кафедру');
        audienceId = String(kaf.id);
    } else if (audienceType === 'parallel') {
        const parallel = String(rawAudience || '').trim();
        const classes = validationContext?.classes || await listClasses();
        if (!parallel || !classes.some((item) => parallelFromName(item.name) === parallel)) throw new Error('Выберите существующую параллель');
        audienceId = parallel;
    } else if (audienceType === 'multiple_classes') {
        const ids = parseIdList(rawAudience);
        const valid = validationContext?.classIds ? ids.every((id) => validationContext.classIds.has(id)) : (await Promise.all(ids.map((id) => getKafById(id, 1)))).every(Boolean);
        if (!ids.length || !valid) throw new Error('Выберите существующие классы');
        audienceId = ids.join(',');
    } else if (audienceType === 'specific_users') {
        const ids = parseIdList(rawAudience);
        if (!ids.length) throw new Error('Выберите хотя бы одного пользователя');
        await assertActiveUsers(ids);
        audienceId = ids.join(',');
    }
    const responsibleIds = parseIdList(body.responsible_ids);
    if (audienceId?.length > 255 || responsibleIds.join(',').length > 255) throw new Error('Список участников или ответственных слишком длинный. Сократите список или выберите группу.');
    if (!responsibleIds.length) throw new Error('Выберите хотя бы одного ответственного');
    if (validationContext?.staffUserIds) {
        if (!responsibleIds.every((id) => validationContext.staffUserIds.has(id))) throw new Error('Выбранный пользователь недоступен в SSO');
    } else {
        await assertActiveUsers(responsibleIds, STAFF_ROLE_IDS);
    }
    const departmentId = body.department_id ? Number(body.department_id) : null;
    if (departmentId && !(await getKafById(departmentId, 2))) throw new Error('Указана несуществующая кафедра');
    const rewardType = body.enable_rewards ? String(body.reward_type || 'educational') : 'none';
    if (!rewardTypes.has(rewardType)) throw new Error('Некорректная награда');
    const rewardPlaces = rewardType === 'competitive' ? Number(body.places_count || 3) : null;
    if (rewardPlaces != null && (!Number.isInteger(rewardPlaces) || rewardPlaces < 1 || rewardPlaces > 100)) throw new Error('Некорректное количество призовых мест');
    return {
        title,
        description,
        eventTypeId,
        departmentId,
        subjectId,
        start,
        end,
        location: String(body.location || '').trim().slice(0, 255) || null,
        level: levels.has(body.level) ? body.level : 'school',
        audienceType,
        audienceId,
        isAdminEvent: body.is_admin_event ? 1 : 0,
        registrationEnabled: body.is_registration_enabled ? 1 : 0,
        rewardType,
        rewardPlaces,
        responsibleIds: responsibleIds.join(',')
    };
}

async function resetApprovals(connection, eventId, admins) {
    if (!admins.length) throw new Error('В SSO нет назначенных администраторов Calendar');
    await connection.query('DELETE FROM event_approvals WHERE event_id = ?', [eventId]);
    for (const admin of admins) {
        await connection.query(
            "INSERT INTO event_approvals (event_id, user_id, role_type, status, order_index) VALUES (?, ?, 'admin', 'pending', 0)",
            [eventId, admin.id]
        );
    }
}

async function insertEventAwaitingApproval(connection, input, creatorId, admins) {
    const [result] = await connection.query(`
        INSERT INTO events (title, description, event_type_id, department_id, subject_id, start_datetime, end_datetime, location, level, status, target_audience_type, target_audience_id, is_admin_event, is_registration_enabled, reward_type, reward_places, created_by, responsible_ids)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'WAITING_ADMIN', ?, ?, ?, ?, ?, ?, ?, ?)
    `, [input.title, input.description, input.eventTypeId, input.departmentId, input.subjectId, input.start, input.end, input.location, input.level, input.audienceType, input.audienceId, input.isAdminEvent, input.registrationEnabled, input.rewardType, input.rewardPlaces, creatorId, input.responsibleIds]);
    await resetApprovals(connection, result.insertId, admins);
    return Number(result.insertId);
}

function resolveYearPlanAudience(record, classes) {
    if (record.audienceAll) return { type: 'all', ids: [] };
    const classIds = classes
        .filter((item) => record.grades.includes(Number(parallelFromName(item.name))))
        .map((item) => Number(item.id));
    const missingGrades = record.grades.filter((grade) => !classIds.some((id) => {
        const classItem = classes.find((item) => Number(item.id) === id);
        return Number(parallelFromName(classItem?.name)) === grade;
    }));
    if (missingGrades.length) {
        throw importError(`Строка CSV ${record.sourceRows.join(', ')}: в SSO нет активного класса для параллели ${missingGrades.join(', ')}.`);
    }
    return { type: 'multiple_classes', ids: [...new Set(classIds)] };
}

async function prepareYearPlanImport(csv, fileName, actor) {
    assertYearPlanImportActor(actor);
    const { snapshotHash, records } = buildYearPlanImportRecords(csv, fileName);
    const [[eventTypes], classes, staff, admins] = await Promise.all([
        pool.query('SELECT id, name FROM event_types WHERE name = ?', [YEAR_PLAN_IMPORT.defaultEventType]),
        listClasses(),
        listActiveUsers(STAFF_ROLE_IDS),
        getCalendarAdmins()
    ]);
    const eventType = eventTypes[0];
    if (!eventType) throw importError(`В Calendar отсутствует тип мероприятия «${YEAR_PLAN_IMPORT.defaultEventType}».`);
    if (!admins.length) throw importError('В SSO нет назначенных администраторов Calendar.');
    const staffUserIds = new Set(staff.map((item) => Number(item.id)));
    if (!staffUserIds.has(Number(actor.id))) throw importError('Учётная запись Юниковой Марины недоступна среди активных сотрудников SSO.', 403);
    const validationContext = {
        eventTypeIds: new Set([Number(eventType.id)]),
        classIds: new Set(classes.map((item) => Number(item.id))),
        classes,
        staffUserIds
    };
    const preparedRecords = [];
    for (const record of records) {
        const audience = resolveYearPlanAudience(record, classes);
        const input = await normalizeEventInput({
            title: record.title,
            description: record.description,
            event_type_id: eventType.id,
            start_datetime: `${record.sourceDate}T09:00`,
            end_datetime: `${record.sourceDate}T18:00`,
            target_audience_type: audience.type,
            target_audience_ids: audience.ids.join(','),
            responsible_ids: String(actor.id),
            level: 'school'
        }, validationContext);
        preparedRecords.push({ ...record, input, audience });
    }
    const marker = yearPlanImportMarker(snapshotHash);
    const [existing] = await pool.query('SELECT id FROM events WHERE description LIKE ? LIMIT 1', [`${marker}%`]);
    if (existing.length) throw importError('Этот CSV-снимок уже был импортирован. Повторный запуск не создаёт дубли.', 409);
    return { snapshotHash, marker, records: preparedRecords, admins };
}

function yearPlanImportSummary(prepared) {
    return {
        events: prepared.records.length,
        notes: prepared.records.filter((record) => record.sourceColumns.length === 1 && record.sourceColumns[0] === 'комментарии').length,
        allAudience: prepared.records.filter((record) => record.audience.type === 'all').length,
        multipleClasses: prepared.records.filter((record) => record.audience.type === 'multiple_classes').length,
        sourceRows: [...new Set(prepared.records.flatMap((record) => record.sourceRows))].length,
        startsAt: YEAR_PLAN_IMPORT.startDate,
        defaultTime: '09:00–18:00'
    };
}

function titleNormalizationSignature(actorId, previewHash, expiresAt) {
    const secret = process.env.AUTH_SESSION_SECRET || process.env.JWT_SECRET;
    if (!secret) throw importError('Не настроен секрет для подтверждения правки названий.', 503);
    return crypto.createHmac('sha256', secret)
        .update(`year-plan-title-normalization:v1:${actorId}:${previewHash}:${expiresAt}`)
        .digest('base64url');
}

function createTitleNormalizationPreviewToken(actorId, previewHash) {
    const expiresAt = Math.floor(Date.now() / 1000) + YEAR_PLAN_IMPORT.previewTtlSeconds;
    return { expiresAt, signature: titleNormalizationSignature(actorId, previewHash, expiresAt) };
}

function verifyTitleNormalizationPreviewToken(actorId, previewHash, expiresAt, signature) {
    if (!Number.isInteger(Number(expiresAt)) || Number(expiresAt) < Math.floor(Date.now() / 1000)) {
        throw importError('Срок действия предварительного просмотра истёк. Проверьте список названий заново.');
    }
    const expected = titleNormalizationSignature(actorId, previewHash, Number(expiresAt));
    const actual = String(signature || '');
    if (!actual || actual.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
        throw importError('Подтверждение не соответствует проверенному списку правок.', 403);
    }
}

export function buildYearPlanTitleNormalization(events) {
    const changeBySourceTitle = new Map(YEAR_PLAN_TITLE_NORMALIZATION.corrections.map((item) => [item.from, item]));
    const sourceCounts = new Map();
    for (const event of events) {
        if (changeBySourceTitle.has(event.title)) {
            sourceCounts.set(event.title, Number(sourceCounts.get(event.title) || 0) + 1);
        }
    }
    const foundSourceCount = [...sourceCounts.values()].reduce((total, count) => total + count, 0);
    if (foundSourceCount === 0) {
        return { alreadyApplied: true, corrections: [], editorialReview: [] };
    }

    const mismatches = YEAR_PLAN_TITLE_NORMALIZATION.corrections
        .filter((item) => Number(sourceCounts.get(item.from) || 0) !== item.expected)
        .map((item) => `«${item.from}»: ожидалось ${item.expected}, найдено ${Number(sourceCounts.get(item.from) || 0)}`);
    if (mismatches.length) {
        throw importError(`Набор исходных названий изменился; правка остановлена: ${mismatches.join('; ')}.`, 409);
    }

    const corrections = events
        .map((event) => {
            const change = changeBySourceTitle.get(event.title);
            return change ? {
                id: Number(event.id),
                date: String(event.source_date || event.start_datetime || '').slice(0, 10),
                from: change.from,
                to: change.to,
                audienceType: event.target_audience_type
            } : null;
        })
        .filter(Boolean)
        .sort((left, right) => left.date.localeCompare(right.date) || left.id - right.id);

    for (const correction of corrections) {
        if (!correction.to || correction.to.length > 100) {
            throw importError(`Исправленное название мероприятия #${correction.id} не проходит ограничение в 100 символов.`);
        }
    }

    const collisionKeys = new Map();
    for (const event of events) {
        const correction = changeBySourceTitle.get(event.title);
        const effectiveTitle = correction ? correction.to : event.title;
        const key = [event.source_date || event.start_datetime, event.target_audience_type, event.target_audience_id, effectiveTitle].join('\u0000');
        const previous = collisionKeys.get(key);
        if (previous) {
            throw importError(`Правка создаёт дубликат названия для одной даты и аудитории (карточки #${previous.id} и #${event.id}).`, 409);
        }
        collisionKeys.set(key, event);
    }

    const reviewReasonByTitle = new Map(YEAR_PLAN_TITLE_NORMALIZATION.editorialReview.map((item) => [item.title, item.reason]));
    const editorialReview = events
        .filter((event) => reviewReasonByTitle.has(event.title))
        .map((event) => ({
            id: Number(event.id),
            date: String(event.source_date || event.start_datetime || '').slice(0, 10),
            title: event.title,
            reason: reviewReasonByTitle.get(event.title)
        }))
        .sort((left, right) => left.date.localeCompare(right.date) || left.id - right.id);
    return { alreadyApplied: false, corrections, editorialReview };
}

function titleNormalizationPreviewHash(marker, normalization) {
    const payload = JSON.stringify({ marker, corrections: normalization.corrections });
    return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

async function prepareYearPlanTitleNormalization(actor) {
    assertYearPlanImportActor(actor);
    const marker = yearPlanImportMarker(YEAR_PLAN_TITLE_NORMALIZATION.sourceSnapshotHash);
    const [[events], admins] = await Promise.all([
        pool.query(`
            SELECT id, title, description, status, created_by, target_audience_type, target_audience_id,
                   DATE_FORMAT(start_datetime, '%Y-%m-%d') AS source_date
              FROM events
             WHERE description LIKE ?
             ORDER BY start_datetime ASC, id ASC
        `, [`${marker}%`]),
        getCalendarAdmins(),
        assertActiveUsers([actor.id])
    ]);
    if (!admins.length) throw importError('В SSO нет назначенных администраторов Calendar.');
    if (events.length !== YEAR_PLAN_TITLE_NORMALIZATION.expectedEventCount) {
        throw importError(`Для снимка 26-27 ожидалось ${YEAR_PLAN_TITLE_NORMALIZATION.expectedEventCount} карточек, найдено ${events.length}. Правка остановлена.`, 409);
    }
    const changedEvent = events.find((event) => !sameUserId(event.created_by, actor.id) || event.status !== 'WAITING_ADMIN');
    if (changedEvent) {
        throw importError(`Карточка #${changedEvent.id} больше не принадлежит Марине или уже не ожидает модерации. Правка остановлена.`, 409);
    }
    const normalization = buildYearPlanTitleNormalization(events);
    return {
        marker,
        admins,
        normalization,
        previewHash: normalization.alreadyApplied ? null : titleNormalizationPreviewHash(marker, normalization)
    };
}

async function autoCompleteEvents() {
    try {
        const now = moscowSqlDateTime();
        const [events] = await pool.query("SELECT id, title, created_by FROM events WHERE status = 'APPROVED' AND end_datetime <= ?", [now]);
        for (const event of events) {
            const [update] = await pool.query("UPDATE events SET status = 'COMPLETED' WHERE id = ? AND status = 'APPROVED' AND end_datetime <= ?", [event.id, now]);
            if (update.affectedRows !== 1) continue;
            await createNotification(event.created_by, event.id, 'completed', `Мероприятие «${event.title}» автоматически завершено.`);
            const [participants] = await pool.query('SELECT user_id FROM event_participants WHERE event_id = ?', [event.id]);
            await Promise.all(participants.filter((item) => item.user_id !== event.created_by).map((item) => createNotification(item.user_id, event.id, 'completed', `Мероприятие «${event.title}» завершено.`)));
        }
    } catch (error) {
        mlog('[ERROR]', 'Автозавершение мероприятий', error.code || error.message);
    }
}

export async function sendEventReminders() {
    try {
        const now = moscowSqlDateTime();
        const [events] = await pool.query(`
            SELECT id, title, start_datetime, created_by FROM events
             WHERE status = 'APPROVED'
               AND start_datetime > ?
               AND start_datetime <= DATE_ADD(?, INTERVAL 1 HOUR)
        `, [now, now]);
        for (const event of events) {
            const db = await pool.getConnection();
            try {
                await db.beginTransaction();
                const [[active]] = await db.query("SELECT id FROM events WHERE id = ? AND status = 'APPROVED' AND start_datetime > ? FOR UPDATE", [event.id, moscowSqlDateTime()]);
                if (active) {
                    const [participants] = await db.query('SELECT user_id FROM event_participants WHERE event_id = ?', [event.id]);
                    const recipients = new Set([event.created_by, ...participants.map(row => row.user_id)]);
                    const [existing] = await db.query("SELECT user_id FROM notifications WHERE event_id = ? AND type = 'reminder'", [event.id]);
                    for (const row of existing) recipients.delete(row.user_id);
                    const message = `Напоминание: мероприятие «${event.title}» начнётся в ${eventWallTime(event.start_datetime).slice(11, 16)} по Москве.`;
                    if (recipients.size) await db.query('INSERT INTO notifications (user_id,event_id,type,message) VALUES ?',
                        [[...recipients].map(id => [id, event.id, 'reminder', message])]);
                }
                await db.commit();
            } catch (error) {
                await db.rollback();
                throw error;
            } finally { db.release(); }
        }
    } catch (error) {
        mlog('[ERROR]', 'Напоминания о мероприятиях', error.code || error.message);
    }
}

if (process.env.NODE_ENV !== 'test') {
    cron.schedule('0 * * * *', autoCompleteEvents);
    cron.schedule('*/15 * * * *', sendEventReminders);
    cron.schedule('* * * * *', runDueGoogleCalendarSyncs);
}

app.get('/privacy', (_req, res) => {
    res.status(200).render('privacy', {
        layout: false,
        title: 'Политика конфиденциальности'
    });
});

app.get('/terms', (_req, res) => {
    res.status(200).render('terms', {
        layout: false,
        title: 'Условия использования'
    });
});

app.get('/', requirePageAuth, loadSelectedChild, async (req, res) => {
    try {
        const actor = user(req);
        const [[types], pendingCount] = await Promise.all([
            pool.query('SELECT * FROM event_types ORDER BY name'),
            req.calendarChild ? 0 : assignedPendingCount(actor)
        ]);
        const view = req.calendarChild ? 'children' : workspaceViewFromQuery(req.query, actor, pendingCount);
        const navigation = workspaceNavigation(actor, { pendingCount, unreadCount: res.locals.unreadCount });
        const mobileNavigation = [
            navigation.find((item) => item.view === 'calendar'),
            navigation.find((item) => item.view === 'moderation') || navigation.find((item) => item.view === 'children') || navigation.find((item) => item.view === 'mine'),
            navigation.find((item) => item.view === 'notifications')
        ].filter(Boolean).map((item) => ({ ...item, isActive: item.view === view }));
        res.render('calendar/index', {
            title: 'Календарь мероприятий',
            types,
            workspaceNavigation: navigation.map((item) => ({ ...item, isActive: item.view === view })),
            workspaceMobileNavigation: mobileNavigation,
            workspaceState: {
            view,
            scope: workspaceScopeForView(view),
            panel: '',
            event: Number(req.query.event) || null,
            compose: String(req.query.compose || ''),
            search: String(req.query.search || ''),
            status: normalizedEventStatus(req.query.status),
            type: Number(req.query.type) || null,
            from: String(req.query.from || ''),
            to: String(req.query.to || '')
        }
        });
    } catch (error) {
        mlog('[ERROR]', 'Загрузка календаря', error.code || error.message);
        pageError(res, 500, 'Ошибка сервера');
    }
});

app.get('/admin/settings', requirePageAuth, requirePermission('manage_settings'), (req, res) => workspaceRedirect(req, res, { panel: 'settings' }));

app.get('/integrations/google-calendar/connect', requirePageAuth, (req, res) => {
    if (!googleCalendarConfigured()) return pageError(res, 503, 'Интеграция Google Calendar пока не настроена');
    try {
        const state = crypto.randomBytes(24).toString('base64url');
        const codeVerifier = crypto.randomBytes(48).toString('base64url');
        const payload = {
            state,
            codeVerifier,
            uid: Number(user(req).id),
            exp: Math.floor(Date.now() / 1_000) + 10 * 60
        };
        res.cookie(googleOAuthStateCookieName, signGoogleOAuthState(payload), googleOAuthCookieOptions());
        res.redirect(googleAuthorizationURL({ state, codeVerifier }));
    } catch (error) {
        mlog('[ERROR]', 'Начало OAuth Google Calendar', error.code || error.message);
        pageError(res, 503, 'Не удалось начать подключение Google Calendar');
    }
});

app.get('/integrations/google-calendar/callback', requirePageAuth, async (req, res) => {
    const saved = readGoogleOAuthState(req.cookies?.[googleOAuthStateCookieName]);
    const state = String(req.query.state || '');
    const code = String(req.query.code || '');
    res.clearCookie(googleOAuthStateCookieName, googleOAuthCookieOptions());
    if (!saved || !code || !safeEqualText(state, saved.state) || Number(saved.uid) !== Number(user(req).id)) {
        return pageError(res, 400, 'Подтверждение Google Calendar не прошло проверку. Подключите календарь заново.');
    }
    try {
        const { tokens, identity } = await exchangeGoogleAuthorizationCode(code, saved.codeVerifier);
        const encrypted = encryptGoogleRefreshToken(tokens.refresh_token);
        const [sameAccountRows] = await pool.query(`
            SELECT * FROM google_calendar_connections
             WHERE user_id = ? AND google_subject = ?
             ORDER BY id DESC LIMIT 1
        `, [user(req).id, identity.subject]);
        let connection = sameAccountRows[0] || null;
        let managedCalendar;
        if (connection) {
            managedCalendar = { id: connection.calendar_id, summary: connection.calendar_name };
            try {
                const { data } = await googleCalendarClient(tokens.refresh_token).calendars.get({ calendarId: connection.calendar_id });
                if (data?.id) managedCalendar = { id: data.id, summary: data.summary || connection.calendar_name };
            } catch (error) {
                if (Number(error?.code || error?.response?.status) !== 404) throw error;
                managedCalendar = await createManagedCalendar(tokens.refresh_token);
            }
        } else {
            managedCalendar = await createManagedCalendar(tokens.refresh_token);
        }
        // Switching back to a previously linked account must also retire the current account.
        const db = await pool.getConnection();
        let retired;
        try {
            await db.beginTransaction();
            const [existing] = await db.query(
                "SELECT * FROM google_calendar_connections WHERE user_id = ? AND status <> 'disconnected' FOR UPDATE",
                [user(req).id]
            );
            retired = existing.filter(row => row.id !== connection?.id);
            if (retired.length) {
                await db.query(`
                    UPDATE google_calendar_connections
                       SET status = 'disconnected', refresh_token_ciphertext = NULL, refresh_token_iv = NULL, refresh_token_tag = NULL,
                           token_key_version = NULL, sync_requested_at = NULL, next_sync_at = NULL, sync_lock_until = NULL
                     WHERE user_id = ? AND id IN (?)
                `, [user(req).id, retired.map(row => row.id)]);
            }
            if (connection) {
                await db.query(`
                    UPDATE google_calendar_connections
                       SET google_email = ?, calendar_id = ?, calendar_name = ?, token_key_version = ?, refresh_token_ciphertext = ?, refresh_token_iv = ?, refresh_token_tag = ?,
                           status = 'active', sync_requested_at = ?, next_sync_at = ?, sync_lock_until = NULL,
                           last_error_code = NULL, last_error_message = NULL, retry_count = 0
                     WHERE id = ?
                `, [identity.email, managedCalendar.id, managedCalendar.summary, encrypted.token_key_version, encrypted.refresh_token_ciphertext, encrypted.refresh_token_iv, encrypted.refresh_token_tag,
                    moscowSqlDateTime(), moscowSqlDateTime(), connection.id]);
                if (managedCalendar.id !== connection.calendar_id) {
                    await db.query("UPDATE google_calendar_event_links SET state = 'orphaned' WHERE connection_id = ?", [connection.id]);
                }
            } else {
                const [created] = await db.query(`
                    INSERT INTO google_calendar_connections (
                        user_id, google_subject, google_email, calendar_id, calendar_name,
                        token_key_version, refresh_token_ciphertext, refresh_token_iv, refresh_token_tag,
                        status, sync_interval_minutes, time_zone, sync_requested_at, next_sync_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'Europe/Moscow', ?, ?)
                `, [user(req).id, identity.subject, identity.email, managedCalendar.id, managedCalendar.summary,
                    encrypted.token_key_version, encrypted.refresh_token_ciphertext, encrypted.refresh_token_iv, encrypted.refresh_token_tag,
                    getGoogleCalendarConfig().defaultIntervalMinutes, moscowSqlDateTime(), moscowSqlDateTime()]);
                connection = { id: created.insertId };
            }
            await db.commit();
        } catch (error) {
            await db.rollback();
            throw error;
        } finally { db.release(); }
        for (const oldConnection of retired) {
            try {
                if (oldConnection.google_subject !== identity.subject && oldConnection.refresh_token_ciphertext) {
                    await revokeGoogleRefreshToken(decryptGoogleRefreshToken(oldConnection));
                }
            } catch (error) {
                mlog('[ERROR]', 'Отзыв предыдущего Google подключения', googleErrorDetails(error).message);
            }
        }
        void syncGoogleCalendarConnection(connection.id, 'reconnect').catch(error => mlog('[ERROR]', 'Запуск Google Calendar', error.code || error.name));
        res.redirect('/?view=google-calendar&connected=1');
    } catch (error) {
        mlog('[ERROR]', 'OAuth callback Google Calendar', googleErrorDetails(error).message);
        pageError(res, 400, 'Не удалось подключить Google Calendar. Проверьте разрешение и попробуйте снова.');
    }
});

app.get('/events/create', requirePageAuth, requirePermission('create_event'), (req, res) => workspaceRedirect(req, res, { compose: 'create' }));

app.get('/events/import/year-plan', requirePageAuth, requirePermission('create_event'), (req, res) => {
    try {
        assertYearPlanImportActor(user(req));
        workspaceRedirect(req, res, { panel: 'import' });
    } catch (error) {
        pageError(res, error.status || 400, error.message || 'Импорт недоступен');
    }
});

app.post('/api/events/import/year-plan/preview', requireApiAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const prepared = await prepareYearPlanImport(req.body?.csv, req.body?.fileName, user(req));
        const preview = createImportPreviewToken(user(req).id, prepared.snapshotHash);
        res.json({
            success: true,
            snapshot: {
                source: `${YEAR_PLAN_IMPORT.sourceName}/${YEAR_PLAN_IMPORT.sheetName}`,
                fileName: String(req.body.fileName || ''),
                sha256: prepared.snapshotHash,
                startDate: YEAR_PLAN_IMPORT.startDate
            },
            summary: yearPlanImportSummary(prepared),
            preview,
            examples: prepared.records.slice(0, 8).map((record) => ({
                title: record.input.title,
                date: record.sourceDate,
                sourceRows: record.sourceRows,
                audience: record.audience.type === 'all' ? 'Все пользователи' : `Классы: ${record.audience.ids.length}`
            }))
        });
    } catch (error) {
        mlog('[ERROR]', 'Предпросмотр импорта годового графика', error.message);
        apiError(res, error.status || 400, error.message || 'Не удалось проверить CSV-снимок');
    }
});

app.post('/api/events/import/year-plan/commit', requireApiAuth, requirePermission('create_event'), async (req, res) => {
    let connection;
    try {
        assertYearPlanImportActor(user(req));
        const snapshot = buildYearPlanImportRecords(req.body?.csv, req.body?.fileName);
        verifyImportPreviewToken(user(req).id, snapshot.snapshotHash, req.body?.expiresAt, req.body?.signature);
        const prepared = await prepareYearPlanImport(req.body?.csv, req.body?.fileName, user(req));
        connection = await pool.getConnection();
        await connection.beginTransaction();
        // Serialize concurrent imports of this plan before the first snapshot read.
        await connection.query('SELECT id FROM event_types WHERE name = ? FOR UPDATE', [YEAR_PLAN_IMPORT.defaultEventType]);
        const [duplicate] = await connection.query('SELECT id FROM events WHERE description LIKE ? LIMIT 1', [`${prepared.marker}%`]);
        if (duplicate.length) throw importError('Этот CSV-снимок уже был импортирован.', 409);
        const manifestRecords = [];
        for (const record of prepared.records) {
            const eventId = await insertEventAwaitingApproval(connection, { ...record.input, isAdminEvent: 0 }, user(req).id, prepared.admins);
            manifestRecords.push({
                eventId,
                sourceRows: record.sourceRows,
                sourceColumns: record.sourceColumns,
                sourceValues: record.sourceValues,
                sourceDate: record.sourceDate,
                title: record.input.title
            });
        }
        await connection.commit();
        connection.release();
        connection = null;
        const summary = yearPlanImportSummary(prepared);
        const notificationText = `Импорт графика «${YEAR_PLAN_IMPORT.sheetName}» завершён: ${summary.events} мероприятий ожидают модерации.`;
        await Promise.all(prepared.admins.map((admin) => createNotification(admin.id, null, 'year_plan_import', notificationText)));
        res.json({
            success: true,
            summary,
            manifest: {
                source: YEAR_PLAN_IMPORT.sourceName,
                sheet: YEAR_PLAN_IMPORT.sheetName,
                fileName: String(req.body.fileName || ''),
                sha256: prepared.snapshotHash,
                importedAt: new Date().toISOString(),
                createdBy: { id: Number(user(req).id), name: user(req).name },
                records: manifestRecords
            }
        });
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (rollbackError) { mlog('[ERROR]', 'Откат импорта годового графика', rollbackError.message); }
        }
        mlog('[ERROR]', 'Импорт годового графика', error.message);
        apiError(res, error.status || 400, error.message || 'Не удалось импортировать CSV-снимок');
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/events/import/year-plan/title-normalization/preview', requireApiAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const prepared = await prepareYearPlanTitleNormalization(user(req));
        const summary = {
            source: `${YEAR_PLAN_IMPORT.sourceName}/${YEAR_PLAN_IMPORT.sheetName}`,
            sha256: YEAR_PLAN_TITLE_NORMALIZATION.sourceSnapshotHash,
            importedEvents: YEAR_PLAN_TITLE_NORMALIZATION.expectedEventCount,
            corrections: prepared.normalization.corrections.length,
            editorialReview: prepared.normalization.editorialReview.length,
            status: 'WAITING_ADMIN'
        };
        res.json({
            success: true,
            alreadyApplied: prepared.normalization.alreadyApplied,
            summary,
            preview: prepared.normalization.alreadyApplied ? null : createTitleNormalizationPreviewToken(user(req).id, prepared.previewHash),
            corrections: prepared.normalization.corrections,
            editorialReview: prepared.normalization.editorialReview
        });
    } catch (error) {
        mlog('[ERROR]', 'Предпросмотр правки названий годового графика', error.message);
        apiError(res, error.status || 400, error.message || 'Не удалось проверить названия мероприятий');
    }
});

app.post('/api/events/import/year-plan/title-normalization/commit', requireApiAuth, requirePermission('create_event'), async (req, res) => {
    let connection;
    try {
        const prepared = await prepareYearPlanTitleNormalization(user(req));
        if (prepared.normalization.alreadyApplied) {
            throw importError('Однозначные правки названий уже применены. Новые записи не созданы.', 409);
        }
        verifyTitleNormalizationPreviewToken(user(req).id, prepared.previewHash, req.body?.expiresAt, req.body?.signature);
        connection = await pool.getConnection();
        await connection.beginTransaction();
        for (const correction of prepared.normalization.corrections) {
            const [result] = await connection.query(`
                UPDATE events
                   SET title = ?
                 WHERE id = ?
                   AND title = ?
                   AND created_by = ?
                   AND status = 'WAITING_ADMIN'
                   AND description LIKE ?
            `, [correction.to, correction.id, correction.from, user(req).id, `${prepared.marker}%`]);
            if (result.affectedRows !== 1) {
                throw importError(`Карточка #${correction.id} изменилась после предпросмотра. Правка отменена целиком.`, 409);
            }
        }
        await connection.commit();
        connection.release();
        connection = null;
        const notificationText = `Уточнены названия ${prepared.normalization.corrections.length} мероприятий из графика «${YEAR_PLAN_IMPORT.sheetName}»; статусы и согласования сохранены.`;
        await Promise.all(prepared.admins.map((admin) => createNotification(admin.id, null, 'year_plan_title_normalization', notificationText)));
        res.json({
            success: true,
            summary: {
                corrections: prepared.normalization.corrections.length,
                editorialReview: prepared.normalization.editorialReview.length,
                status: 'WAITING_ADMIN'
            },
            manifest: {
                source: `${YEAR_PLAN_IMPORT.sourceName}/${YEAR_PLAN_IMPORT.sheetName}`,
                sha256: YEAR_PLAN_TITLE_NORMALIZATION.sourceSnapshotHash,
                correctedAt: new Date().toISOString(),
                correctedBy: { id: Number(user(req).id), name: user(req).name },
                records: prepared.normalization.corrections
            }
        });
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (rollbackError) { mlog('[ERROR]', 'Откат правки названий годового графика', rollbackError.message); }
        }
        mlog('[ERROR]', 'Правка названий годового графика', error.message);
        apiError(res, error.status || 400, error.message || 'Не удалось применить правку названий');
    } finally {
        if (connection) connection.release();
    }
});

app.post('/events/create', requirePageAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const input = await normalizeEventInput(req.body);
        const admins = await getCalendarAdmins();
        let eventId;
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            eventId = await insertEventAwaitingApproval(connection, { ...input, isAdminEvent: user(req).type === 5 ? input.isAdminEvent : 0 }, user(req).id, admins);
            await connection.commit();
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
        await notifyAdmins(eventId, 'new_event', `Новое мероприятие «${input.title}» ожидает решения одного из администраторов.`);
        workspaceRedirect(req, res, { event: eventId, scope: 'mine' });
    } catch (error) { mlog('[ERROR]', 'Создание мероприятия', error.code || error.name); pageError(res, 400, error.code ? 'Не удалось создать мероприятие.' : error.message); }
});

async function renderEventForm(req, res, view, title) {
    const event = await getEvent(req.params.id);
    if (!event || (!sameUserId(event.created_by, user(req).id) && user(req).type !== 5)) return pageError(res, 404, 'Мероприятие не найдено или доступ запрещён');
    const selectedIds = event.target_audience_type === 'specific_users' ? parseIdList(event.target_audience_id) : [];
    const selectedClassIds = event.target_audience_type === 'multiple_classes' ? parseIdList(event.target_audience_id) : [];
    res.render(view, { title, event, ...(await formData()), selectedIds, selectedClassIds, selectedResponsibleIds: parseIdList(event.responsible_ids) });
}

app.get('/events/copy/:id', requirePageAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        if (!event || (!sameUserId(event.created_by, user(req).id) && user(req).type !== 5)) return pageError(res, 404, 'Мероприятие не найдено или доступ запрещён');
        workspaceRedirect(req, res, { event: event.id, compose: 'copy', scope: 'archive' });
    } catch (error) { pageError(res, 500, 'Ошибка загрузки мероприятия'); }
});

app.get('/events/edit/:id', requirePageAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        if (!event || (!sameUserId(event.created_by, user(req).id) && user(req).type !== 5)) return pageError(res, 404, 'Мероприятие не найдено или доступ запрещён');
        if (!editableStatuses.has(event.status)) return pageError(res, 409, 'Мероприятие больше нельзя редактировать.');
        workspaceRedirect(req, res, { event: event.id, compose: 'edit' });
    } catch (error) { pageError(res, 500, 'Ошибка загрузки мероприятия'); }
});

app.post('/events/edit/:id', requirePageAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        if (!event || (!sameUserId(event.created_by, user(req).id) && user(req).type !== 5)) return pageError(res, 403, 'Доступ запрещён');
        if (!editableStatuses.has(event.status)) return pageError(res, 400, 'Редактировать можно только ожидающее или отклонённое мероприятие');
        const input = await normalizeEventInput(req.body);
        const admins = await getCalendarAdmins();
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const [update] = await connection.query(`UPDATE events SET title=?, description=?, event_type_id=?, department_id=?, subject_id=?, start_datetime=?, end_datetime=?, location=?, level=?, target_audience_type=?, target_audience_id=?, is_admin_event=?, is_registration_enabled=?, reward_type=?, reward_places=?, responsible_ids=?, status='WAITING_ADMIN', approved_by=NULL, rejection_reason=NULL, rejected_by=NULL, rejected_at=NULL WHERE id=? AND status=? AND created_by=?`, [input.title, input.description, input.eventTypeId, input.departmentId, input.subjectId, input.start, input.end, input.location, input.level, input.audienceType, input.audienceId, user(req).type === 5 ? input.isAdminEvent : Number(event.is_admin_event), input.registrationEnabled, input.rewardType, input.rewardPlaces, input.responsibleIds, event.id, event.status, event.created_by]);
            if (update.affectedRows !== 1) throw Object.assign(new Error('Статус мероприятия изменился. Обновите карточку.'), { status: 409 });
            await resetApprovals(connection, event.id, admins);
            await connection.commit();
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
        await notifyAdmins(event.id, 'edited', `Мероприятие «${input.title}» изменено и снова ожидает утверждения.`);
        workspaceRedirect(req, res, { event: event.id, scope: sameUserId(event.created_by, user(req).id) ? 'mine' : 'moderation' });
    } catch (error) { mlog('[ERROR]', 'Редактирование мероприятия', error.code || error.name); pageError(res, error.status || 400, error.code ? 'Не удалось сохранить мероприятие.' : error.message); }
});

app.get('/my-events', requirePageAuth, async (req, res) => {
    workspaceRedirect(req, res, { scope: 'mine' });
});

app.get('/child-events', requirePageAuth, requirePermission('view_children'), async (req, res) => {
    workspaceRedirect(req, res, { scope: 'children' });
});

app.get('/events/moderation', requirePageAuth, requirePermission('moderate_event'), async (req, res) => {
    workspaceRedirect(req, res, { scope: 'moderation' });
});

async function approvalsForEvents(eventIds) {
    if (!eventIds.length) return new Map();
    const [rows] = await pool.query(`
        SELECT a.event_id, a.user_id, a.role_type, a.comment, a.updated_at,
               CASE WHEN a.status = 'pending' AND e.status <> 'WAITING_ADMIN' THEN 'not_required'
                    ELSE a.status END AS status
          FROM event_approvals a JOIN events e ON e.id = a.event_id
         WHERE a.event_id IN (${eventIds.map(() => '?').join(',')})
         ORDER BY a.order_index, a.id`, eventIds);
    const people = userNameMap(await getActiveUsersByIds(rows.map((row) => row.user_id)));
    const result = new Map();
    for (const row of rows) {
        const value = { ...row, user_name: people.get(Number(row.user_id))?.name || `Пользователь #${row.user_id}` };
        const group = result.get(Number(row.event_id)) || [];
        group.push(value);
        result.set(Number(row.event_id), group);
    }
    return result;
}

function moderationOutcome(status) {
    const outcomes = {
        APPROVED: {
            statusClass: 'approved',
            title: 'Мероприятие утверждено и опубликовано',
            message: 'Оно уже доступно целевой аудитории в календаре.',
            nextHref: '/',
            nextLabel: 'Открыть календарь'
        },
        REJECTED: {
            statusClass: 'rejected',
            title: 'Мероприятие отклонено',
            message: 'Создатель получил уведомление с причиной и может исправить заявку.',
            nextHref: '/events/moderation',
            nextLabel: 'Вернуться к очереди'
        },
        CANCELED: {
            statusClass: 'canceled',
            title: 'Мероприятие отменено',
            message: 'Оно больше не находится в очереди модерации.',
            nextHref: '/events/moderation',
            nextLabel: 'Вернуться к очереди'
        },
        COMPLETED: {
            statusClass: 'completed',
            title: 'Мероприятие завершено',
            message: 'Оно находится в архиве мероприятий.',
            nextHref: '/events/archive',
            nextLabel: 'Открыть архив'
        },
        WAITING_ADMIN: {
            statusClass: 'waiting',
            title: 'Мероприятие ожидает решения',
            message: 'Откройте очередь модерации, чтобы утвердить или отклонить его.',
            nextHref: '/events/moderation',
            nextLabel: 'Открыть очередь'
        }
    };
    return outcomes[status] || {
        statusClass: 'draft',
        title: 'Статус мероприятия изменился',
        message: 'Проверьте актуальную информацию в календаре.',
        nextHref: '/',
        nextLabel: 'Открыть календарь'
    };
}

app.get('/events/moderation/result/:id', requirePageAuth, requirePermission('moderate_event'), async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        if (!event) return pageError(res, 404, 'Мероприятие не найдено');
        workspaceRedirect(req, res, { event: event.id, scope: event.status === 'WAITING_ADMIN' ? 'moderation' : 'all' });
    } catch (error) { pageError(res, 500, 'Не удалось получить результат модерации'); }
});

function moderationError(status, message) {
    return Object.assign(new Error(message), { status });
}

export async function decideEventModeration(db, actor, eventId, approvalId, decision, reason) {
    if (actor?.type !== 5 && !actor?.roles?.includes(5)) {
        throw moderationError(403, 'Согласовать мероприятие может только администратор Calendar.');
    }
    if (!Number.isSafeInteger(eventId) || eventId < 1) throw moderationError(400, 'Некорректное мероприятие.');
    if (!Number.isSafeInteger(approvalId) || approvalId < 1) {
        throw moderationError(409, 'Обновите карточку мероприятия перед согласованием.');
    }
    const approving = decision === 'approved';
    if (!approving && decision !== 'rejected') throw moderationError(400, 'Некорректное решение.');
    const finalStatus = approving ? 'APPROVED' : 'REJECTED';
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [[event]] = await connection.query('SELECT id, title, created_by, status FROM events WHERE id = ? FOR UPDATE', [eventId]);
        if (!event) throw moderationError(404, 'Мероприятие не найдено.');
        const [[assignment]] = await connection.query(
            "SELECT id, status FROM event_approvals WHERE event_id = ? AND user_id = ? AND role_type = 'admin' FOR UPDATE",
            [eventId, actor.id]
        );
        if (!assignment) throw moderationError(403, 'Вам не назначено согласование этого мероприятия.');
        if (assignment.id !== approvalId) throw moderationError(409, 'Мероприятие изменилось. Обновите карточку.');
        if (event.status === finalStatus && assignment.status === decision) {
            await connection.commit();
            return { event, changed: false };
        }
        if (event.status !== 'WAITING_ADMIN' || assignment.status !== 'pending') {
            throw moderationError(409, 'По мероприятию уже принято решение. Обновите карточку.');
        }

        await connection.query('UPDATE event_approvals SET status = ?, comment = ? WHERE id = ?', [decision, approving ? null : reason, assignment.id]);
        if (approving) {
            await connection.query("UPDATE events SET status = 'APPROVED', approved_by = ? WHERE id = ?", [actor.id, eventId]);
        } else {
            await connection.query("UPDATE events SET status = 'REJECTED', rejected_by = ?, rejected_at = NOW(), rejection_reason = ? WHERE id = ?", [actor.id, reason, eventId]);
        }
        await connection.commit();
        return { event: { ...event, status: finalStatus }, changed: true };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally { connection.release(); }
}

function moderateEvent(decision) {
    return async (req, res) => {
        const actor = user(req);
        const reason = String(req.body?.rejection_reason || '').trim().slice(0, 500) || 'Без указания причины';
        try {
            const { event, changed } = await decideEventModeration(
                pool, actor, Number(req.params.id), Number(req.body?.approval_id), decision, reason
            );
            if (changed) {
                const approved = decision === 'approved';
                const message = approved
                    ? `Мероприятие «${event.title}» утверждено и опубликовано.`
                    : `Мероприятие «${event.title}» отклонено. Причина: ${reason}`;
                await createNotification(event.created_by, event.id, decision, message);
                await notifyAdmins(event.id, decision, approved ? message : `Мероприятие «${event.title}» отклонено администратором ${actor.name}.`, [actor.id, event.created_by]);
                if (approved) await requestGoogleCalendarSyncForEventChange();
            }
            workspaceRedirect(req, res, { event: event.id, status: event.status, scope: decision === 'approved' ? 'all' : 'archive' });
        } catch (error) {
            if (!error.status) mlog('[ERROR]', 'Не удалось сохранить решение по мероприятию', error.code || error.name);
            pageError(res, error.status || 500, error.status ? error.message : 'Не удалось сохранить решение.');
        }
    };
}

app.post('/events/admin-approve/:id', requirePageAuth, moderateEvent('approved'));
app.post('/events/reject/:id', requirePageAuth, moderateEvent('rejected'));

app.post('/events/resend/:id', requirePageAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        if (!event || !sameUserId(event.created_by, user(req).id) || event.status !== 'REJECTED') return pageError(res, 400, 'Можно повторно отправить только своё отклонённое мероприятие');
        const admins = await getCalendarAdmins();
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const [update] = await connection.query("UPDATE events SET status = 'WAITING_ADMIN', approved_by = NULL, rejected_by = NULL, rejected_at = NULL, rejection_reason = NULL WHERE id = ? AND created_by = ? AND status = 'REJECTED'", [event.id, user(req).id]);
            if (update.affectedRows !== 1) {
                await connection.rollback();
                return pageError(res, 409, 'Статус мероприятия изменился. Обновите карточку.');
            }
            await resetApprovals(connection, event.id, admins);
            await connection.commit();
        } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
        await notifyAdmins(event.id, 'resubmitted', `Мероприятие «${event.title}» повторно отправлено на утверждение.`);
        workspaceRedirect(req, res, { event: event.id, scope: 'mine' });
    } catch (error) { pageError(res, 500, 'Ошибка сервера'); }
});

app.get('/events/archive', requirePageAuth, async (req, res) => {
    workspaceRedirect(req, res, { scope: 'archive' });
});

app.get('/analytics', requirePageAuth, requirePermission('view_analytics'), async (req, res) => {
    workspaceRedirect(req, res, { panel: 'analytics' });
});

app.get('/api/events', requireApiAuth, loadSelectedChild, async (req, res) => {
    try { res.json(await workspaceEventsFor(user(req), req.query, req.calendarChild)); }
    catch (error) { mlog('[ERROR]', 'API событий', error.message); apiError(res, 500, 'Ошибка сервера'); }
});

app.get('/api/workspace/events', requireApiAuth, loadSelectedChild, async (req, res) => {
    try { res.json(await workspaceEventPageFor(user(req), req.query, req.calendarChild)); }
    catch (error) { mlog('[ERROR]', 'API представления событий', error.message); apiError(res, 500, 'Не удалось загрузить события'); }
});

app.get('/api/workspace', requireApiAuth, loadSelectedChild, async (req, res) => {
    try {
        const actor = user(req);
        const [assignedCount, types, allEvents, unreadRows] = await Promise.all([
            req.calendarChild ? 0 : assignedPendingCount(actor),
            pool.query('SELECT id, name FROM event_types ORDER BY name').then(([rows]) => rows),
            req.calendarChild ? selectedChildEvents(req.calendarChild) : visibleEventsFor(actor, { includeArchived: true }),
            pool.query('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0', [actor.id]).then(([rows]) => rows)
        ]);
        const [children, teachers] = await Promise.all([
            req.calendarChild ? [req.calendarChild] : actor.type === 6 ? getChildrenForParent(actor.id) : [],
            actor.type === 5 ? listActiveUsers([2, 3, 4]) : []
        ]);
        const counts = {
            all: allEvents.length,
            approved: allEvents.filter((event) => event.status === 'APPROVED').length,
            pending: actor.type === 5 ? assignedCount : allEvents.filter((event) => event.status === 'WAITING_ADMIN').length,
            archive: allEvents.filter((event) => archivedEventStatuses.has(event.status)).length,
            reviews: allEvents.filter((event) => event.review_text).length
        };
        const unreadCount = Number(unreadRows[0]?.count || 0);
        res.json({
            user: { id: actor.id, name: actor.name, type: actor.type, role_name: actor.role_name, permissions: actor.permissions },
            selected_child: req.calendarChild ? { id: req.calendarChild.id, name: req.calendarChild.name } : null,
            types,
            children: children.map((child) => ({ id: child.id, name: child.name, class_name: child.kaf_name || '' })),
            teachers: teachers.map((teacher) => ({ id: teacher.id, name: teacher.name })),
            can_import_year_plan: canImportYearPlan(actor),
            default_view: workspaceDefaultView(actor, counts.pending),
            navigation: workspaceNavigation(actor, { pendingCount: counts.pending, unreadCount }),
            unread_count: unreadCount,
            contextual_counts: {
                visible: counts.all,
                upcoming: allEvents.filter((event) => new Date(event.start_datetime).getTime() >= Date.now() && event.status === 'APPROVED').length,
                pending: counts.pending
            },
            counts
        });
    } catch (error) { apiError(res, 500, 'Не удалось загрузить рабочее пространство'); }
});

app.get('/api/integrations/google-calendar', requireApiAuth, async (req, res) => {
    try { res.json(await googleConnectionWorkspace(user(req))); }
    catch (error) {
        mlog('[ERROR]', 'Статус Google Calendar', error.code || error.message);
        apiError(res, 500, 'Не удалось загрузить состояние Google Calendar');
    }
});

app.patch('/api/integrations/google-calendar/settings', requireApiAuth, requireSameOrigin, async (req, res) => {
    try {
        if (!googleCalendarConfigured()) return apiError(res, 503, 'Интеграция Google Calendar пока не настроена');
        const actor = user(req);
        const connection = await currentGoogleConnection(actor.id);
        if (!connection || connection.status === 'disconnected') return apiError(res, 404, 'Сначала подключите Google Calendar');
        if (connection.status === 'reauth_required') return apiError(res, 409, 'Сначала переподключите Google Calendar');
        const interval = Number(req.body?.sync_interval_minutes);
        if (!GOOGLE_SYNC_INTERVALS.includes(interval)) return apiError(res, 400, 'Выберите допустимый интервал синхронизации');
        const dailyTime = interval === 1440 ? String(req.body?.daily_sync_time || '') : null;
        if (interval === 1440 && !/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyTime)) return apiError(res, 400, 'Укажите время ежедневной сверки');
        const selectedIds = [...new Set(parseIdList(req.body?.selected_subject_ids))];
        if (actor.type !== 6 && selectedIds.length) return apiError(res, 400, 'Выбор детей доступен только родителю');
        if (actor.type === 6) {
            const children = await getChildrenForParent(actor.id);
            const available = new Set(children.map((child) => Number(child.id)));
            if (!selectedIds.every((id) => available.has(id))) return apiError(res, 400, 'Можно выбрать только своих активных детей');
        }
        const enabled = req.body?.sync_enabled !== false;
        const status = enabled ? 'active' : 'paused';
        const nextSync = enabled ? nextGoogleSyncAt(interval, dailyTime) : null;
        const db = await pool.getConnection();
        try {
            await db.beginTransaction();
            const [settings] = await db.query(`
                UPDATE google_calendar_connections
                   SET status = ?, sync_interval_minutes = ?, daily_sync_time = ?, next_sync_at = ?,
                       sync_requested_at = CASE WHEN ? THEN ? ELSE NULL END,
                       last_error_code = CASE WHEN ? THEN NULL ELSE last_error_code END,
                       last_error_message = CASE WHEN ? THEN NULL ELSE last_error_message END
                 WHERE id = ? AND user_id = ? AND status IN ('active', 'paused', 'error')
                   AND (sync_lock_until IS NULL OR sync_lock_until < ?)
            `, [status, interval, dailyTime, nextSync, enabled ? 1 : 0, enabled ? moscowSqlDateTime() : null,
                enabled ? 1 : 0, enabled ? 1 : 0, connection.id, actor.id, moscowSqlDateTime()]);
            if (settings.affectedRows !== 1) {
                await db.rollback();
                return apiError(res, 409, 'Подключение изменилось или идёт синхронизация. Обновите страницу через минуту.');
            }
            if (actor.type === 6) {
                await db.query('DELETE FROM google_calendar_connection_subjects WHERE connection_id = ?', [connection.id]);
                if (selectedIds.length) await db.query(
                    `INSERT INTO google_calendar_connection_subjects (connection_id, subject_user_id) VALUES ${selectedIds.map(() => '(?, ?)').join(', ')}`,
                    selectedIds.flatMap((id) => [connection.id, id])
                );
            }
            await db.commit();
        } catch (error) {
            await db.rollback();
            throw error;
        } finally { db.release(); }
        if (enabled) void syncGoogleCalendarConnection(connection.id, 'event_change').catch(error => mlog('[ERROR]', 'Запуск Google Calendar', error.code || error.name));
        res.json({ success: true, ...(await googleConnectionWorkspace(actor)) });
    } catch (error) {
        mlog('[ERROR]', 'Настройки Google Calendar', error.code || error.message);
        apiError(res, 400, error.message || 'Не удалось сохранить настройки Google Calendar');
    }
});

app.post('/api/integrations/google-calendar/sync', requireApiAuth, requireSameOrigin, async (req, res) => {
    try {
        if (!googleCalendarConfigured()) return apiError(res, 503, 'Интеграция Google Calendar пока не настроена');
        const connection = await currentGoogleConnection(user(req).id);
        if (!connection || !['active', 'error'].includes(connection.status)) return apiError(res, 400, 'Подключение должно быть активно для синхронизации');
        const [request] = await pool.query(`UPDATE google_calendar_connections SET sync_requested_at = ?, status = 'active'
            WHERE id = ? AND user_id = ? AND status IN ('active', 'error') AND refresh_token_ciphertext IS NOT NULL`,
        [moscowSqlDateTime(), connection.id, user(req).id]);
        if (request.affectedRows !== 1) return apiError(res, 409, 'Проверьте подключение Google Calendar');
        const summary = await syncGoogleCalendarConnection(connection.id, 'manual');
        if (summary?.failed) return apiError(res, 502, summary.message);
        res.json({ success: true, started: Boolean(summary), summary: summary || null });
    } catch (error) {
        mlog('[ERROR]', 'Ручная синхронизация Google Calendar', error.code || error.message);
        apiError(res, 400, 'Не удалось запустить синхронизацию Google Calendar');
    }
});

app.post('/api/integrations/google-calendar/disconnect', requireApiAuth, requireSameOrigin, async (req, res) => {
    try {
        if (!googleCalendarConfigured()) return apiError(res, 503, 'Интеграция Google Calendar пока не настроена');
        const connection = await currentGoogleConnection(user(req).id);
        if (!connection || connection.status === 'disconnected') return apiError(res, 404, 'Google Calendar не подключён');
        let revokeFailed = false;
        try {
            if (connection.refresh_token_ciphertext) await revokeGoogleRefreshToken(decryptGoogleRefreshToken(connection));
        } catch (error) {
            revokeFailed = true;
            mlog('[ERROR]', 'Отзыв Google Calendar token', googleErrorDetails(error).message);
        }
        await pool.query(`
            UPDATE google_calendar_connections
               SET status = 'disconnected', token_key_version = NULL, refresh_token_ciphertext = NULL,
                   refresh_token_iv = NULL, refresh_token_tag = NULL, sync_requested_at = NULL,
                   next_sync_at = NULL, sync_lock_until = NULL, last_error_code = NULL, last_error_message = NULL
             WHERE id = ? AND user_id = ?
        `, [connection.id, user(req).id]);
        res.json({ success: true, revoke_failed: revokeFailed });
    } catch (error) {
        mlog('[ERROR]', 'Отключение Google Calendar', error.code || error.message);
        apiError(res, 400, 'Не удалось отключить Google Calendar');
    }
});

app.get('/api/event-form-options', requireApiAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const options = await formData();
        res.json({
            ...options,
            defaults: {
                responsible_ids: [Number(user(req).id)],
                level: 'school',
                target_audience_type: 'class'
            }
        });
    } catch (error) { apiError(res, 500, 'Не удалось загрузить форму мероприятия'); }
});

app.get('/api/workspace/settings', requireApiAuth, requirePermission('manage_settings'), async (req, res) => {
    try {
        const [classes, departments, subjects, eventTypes] = await Promise.all([
            listClasses(), listDepartments(), pool.query('SELECT * FROM subjects ORDER BY name').then(([rows]) => rows), pool.query('SELECT * FROM event_types ORDER BY name').then(([rows]) => rows)
        ]);
        res.json({ classes, departments, subjects, event_types: eventTypes });
    } catch (error) { apiError(res, 500, 'Не удалось загрузить справочники'); }
});

app.get('/api/notifications', requireApiAuth, async (req, res) => {
    try {
        const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 50, 1), 100);
        const [rows] = await pool.query('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', [user(req).id, limit]);
        res.json(rows);
    } catch (error) { apiError(res, 500, 'Не удалось загрузить уведомления'); }
});

app.post('/api/notifications/mark-all-read', requireApiAuth, async (req, res) => {
    try {
        await pool.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [user(req).id]);
        res.json({ success: true });
    } catch (error) { apiError(res, 500, 'Не удалось обновить уведомления'); }
});

app.post('/api/notifications/:id/read', requireApiAuth, async (req, res) => {
    try {
        await pool.query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [Number(req.params.id), user(req).id]);
        res.json({ success: true });
    } catch (error) { apiError(res, 500, 'Не удалось обновить уведомление'); }
});

app.get('/api/events/:id', requireApiAuth, loadSelectedChild, async (req, res) => {
    try {
        const actor = user(req);
        const hasAdminRole = actor.type === 5 || actor.roles?.includes(5);
        const event = await getEvent(req.params.id, !req.calendarChild && hasAdminRole ? actor.id : null);
        if (!event) return apiError(res, 404, 'Мероприятие не найдено');
        if (req.calendarChild) {
            if (!isPublishedSchoolEvent(event) || (!eventTargetsPeople(event, [req.calendarChild])
                && !(await hasEventRegistration(event.id, req.calendarChild.id)))) {
                return apiError(res, 404, 'Мероприятие не найдено');
            }
            const [details] = await enrichEvents([event]);
            return res.json({ ...eventForViewer(details, actor, { child: req.calendarChild }), can_review: false, can_approve_assigned: false });
        }
        const visible = await eventVisibleTo(event, actor);
        const access = !visible || (hasAdminRole && event.assigned_approval_id)
            ? await mainportalEventAccess(pool, ssoPool, actor.id, event, Number(process.env.SSO_SERVICE_ID), actor.roles ?? [actor.type]) : null;
        if (!visible && !access?.read) return apiError(res, 404, 'Мероприятие не найдено');
        const canApprove = Boolean(hasAdminRole && access?.approve && sameUserId(access.approvalId, event.assigned_approval_id));
        const [details] = await enrichEvents([event]);
        res.json({
            ...eventForViewer(details, actor, { canApprove }),
            can_approve_assigned: canApprove,
            assigned_approval_id: canApprove ? Number(event.assigned_approval_id) : null,
            can_review: canReviewEvent(event, actor)
        });
    } catch (error) { apiError(res, 500, 'Ошибка сервера'); }
});

app.get('/api/events/:id/approvals', requireApiAuth, loadSelectedChild, async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        if (!event || req.calendarChild) return apiError(res, 404, 'Мероприятие не найдено');
        if (user(req).type !== 5 && !sameUserId(event.created_by, user(req).id)) {
            const access = await mainportalEventAccess(pool, ssoPool, Number(user(req).id), event, Number(process.env.SSO_SERVICE_ID), user(req).roles ?? [user(req).type]);
            if (!user(req).roles?.includes(5) || !access.approve) return apiError(res, 404, 'Мероприятие не найдено');
        }
        res.json((await approvalsForEvents([event.id])).get(event.id) || []);
    } catch (error) { apiError(res, 500, 'Ошибка сервера'); }
});

function isPublishedSchoolEvent(event) {
    return event?.status === 'APPROVED' && !Number(event.is_admin_event);
}

async function hasEventRegistration(eventId, participantId) {
    const [rows] = await pool.query('SELECT id FROM event_participants WHERE event_id = ? AND user_id = ?', [eventId, participantId]);
    return rows.length > 0;
}

async function participantForRequest(req) {
    const actor = user(req);
    const fromBody = req.body?.child_id;
    const fromQuery = req.query.child_id;
    const value = fromBody === undefined ? fromQuery : fromBody;
    if (value === undefined && actor.type === 1) return { participant: actor };

    const childId = typeof value === 'number' ? String(value) : value;
    if (value !== undefined && (!validChildQuery(childId)
        || (fromBody !== undefined && fromQuery !== undefined && fromQuery !== childId))) {
        return { status: 400, error: 'Некорректный идентификатор ребёнка' };
    }
    if (!hasParentRole(actor) || (value === undefined && actor.type !== 6)) {
        return { status: 403, error: 'Запись недоступна' };
    }
    const children = await getChildrenForParent(actor.id);
    if (value === undefined) {
        return children.length === 1 ? { participant: children[0] } : { status: 400, error: 'Для записи выберите ребёнка' };
    }
    const participant = children.find((child) => sameUserId(child.id, childId));
    return participant ? { participant } : { status: 403, error: 'Нет доступа к календарю этого ребёнка' };
}

async function eventRegistrationForRequest(req, event) {
    if (!isPublishedSchoolEvent(event)) return { status: 404, error: 'Мероприятие не найдено' };
    const result = await participantForRequest(req);
    if (!result.participant) return result;
    const participantId = result.participant.id;
    const inAudience = eventTargetsPeople(event, [result.participant]);
    const registered = await hasEventRegistration(event.id, participantId);
    if (!inAudience && !registered) return { status: 404, error: 'Мероприятие недоступно для участника' };
    const canRegister = inAudience && Boolean(Number(event.is_registration_enabled)) && eventWallTime(event.end_datetime) > eventWallTime(new Date());
    return { participantId, registered, can_register: canRegister, can_unregister: registered };
}

app.post('/api/events/:id/register', requireApiAuth, async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        const registration = await eventRegistrationForRequest(req, event);
        if (registration.status && registration.status !== 404) return apiError(res, registration.status, registration.error);
        if (!registration.can_register) return apiError(res, 403, 'Запись недоступна');
        const { participantId } = registration;
        await assertActiveUsers([participantId]);
        const [result] = await pool.query(`INSERT INTO event_participants (event_id, user_id)
            SELECT e.id, ? FROM events e WHERE e.id = ? AND e.status = 'APPROVED'
                AND e.is_admin_event = 0 AND e.is_registration_enabled = 1 AND e.end_datetime > ?
                AND e.target_audience_type = ? AND (e.target_audience_id <=> ?)
            ON DUPLICATE KEY UPDATE registered_at = registered_at`,
        [participantId, event.id, moscowSqlDateTime(), event.target_audience_type, event.target_audience_id ?? null]);
        if (!result.affectedRows && !(await hasEventRegistration(event.id, participantId))) return apiError(res, 409, 'Условия записи изменились');
        await requestGoogleCalendarSyncForParticipant(participantId);
        res.json({ success: true, participant_id: participantId });
    } catch (error) { apiError(res, 500, 'Ошибка записи'); }
});

app.get('/api/events/:id/is-registered', requireApiAuth, async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        const { status, error, registered, can_register, can_unregister } = await eventRegistrationForRequest(req, event);
        if (status) return apiError(res, status, error);
        res.json({ registered, can_register, can_unregister });
    } catch (error) { apiError(res, 500, 'Ошибка сервера'); }
});

app.post('/api/events/:id/unregister', requireApiAuth, async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        const registration = await eventRegistrationForRequest(req, event);
        if (registration.status) return apiError(res, registration.status, registration.error);
        const { participantId } = registration;
        if (!registration.can_unregister) return res.json({ success: true });
        const [result] = await pool.query(`DELETE ep FROM event_participants ep JOIN events e ON e.id = ep.event_id
            WHERE ep.event_id = ? AND ep.user_id = ? AND e.status = 'APPROVED' AND e.is_admin_event = 0`, [event.id, participantId]);
        if (!result.affectedRows && await hasEventRegistration(event.id, participantId)) return apiError(res, 409, 'Условия записи изменились');
        await requestGoogleCalendarSyncForParticipant(participantId);
        res.json({ success: true });
    } catch (error) { apiError(res, 500, 'Ошибка отмены записи'); }
});

app.get('/api/events/:id/participants', requireApiAuth, async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        const actor = user(req);
        if (!event || (actor.type !== 5 && !sameUserId(event.created_by, actor.id))) return apiError(res, 404, 'Мероприятие не найдено');
        const [rows] = await pool.query('SELECT user_id, registered_at, attended FROM event_participants WHERE event_id = ? ORDER BY registered_at', [event.id]);
        const people = userNameMap(await getActiveUsersByIds(rows.map((row) => row.user_id)));
        res.json(rows.map((row) => ({ ...row, user_name: people.get(Number(row.user_id))?.name || `Пользователь #${row.user_id}`, class_name: people.get(Number(row.user_id))?.kaf_name || null })));
    } catch (error) { apiError(res, 500, 'Ошибка сервера'); }
});

app.post('/api/events/:id/complete', requireApiAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        if (!event || (!sameUserId(event.created_by, user(req).id) && user(req).type !== 5)) return apiError(res, 403, 'Доступ запрещён');
        if (event.status !== 'APPROVED') return apiError(res, 400, 'Можно завершить только утверждённое мероприятие');
        const [update] = await pool.query("UPDATE events SET status = 'COMPLETED' WHERE id = ? AND status = 'APPROVED'", [event.id]);
        if (update.affectedRows !== 1) return apiError(res, 409, 'Статус мероприятия изменился. Обновите карточку.');
        res.json({ success: true });
    } catch (error) { apiError(res, 500, 'Ошибка сервера'); }
});

app.post('/events/delete/:id', requirePageAuth, requirePermission('create_event'), async (req, res) => {
    try {
        const event = await getEvent(req.params.id);
        if (!event || (!sameUserId(event.created_by, user(req).id) && user(req).type !== 5)) return pageError(res, 403, 'Доступ запрещён');
        if (!editableStatuses.has(event.status)) return pageError(res, 400, 'Удалить можно только ожидающее или отклонённое мероприятие');
        const [removed] = await pool.query('DELETE FROM events WHERE id = ? AND status = ? AND created_by = ?', [event.id, event.status, event.created_by]);
        if (removed.affectedRows !== 1) return pageError(res, 409, 'Статус мероприятия изменился. Обновите карточку.');
        workspaceRedirect(req, res, { scope: 'mine', deleted: event.id });
    } catch (error) { pageError(res, 500, 'Ошибка сервера'); }
});

app.post('/events/review/:id', requirePageAuth, async (req, res) => {
    try {
        const actor = user(req);
        const event = await getEvent(req.params.id);
        if (!event || !(await eventVisibleTo(event, actor))) return pageError(res, 404, 'Мероприятие не найдено');
        if (event.status !== 'COMPLETED') return pageError(res, 400, 'Отзыв можно оставить после завершения мероприятия');
        if (!canReviewEvent(event, actor)) return pageError(res, 403, 'Доступ запрещён');
        const review = typeof req.body?.review_text === 'string' ? req.body.review_text.trim() : '';
        if (!review || review.length > 5000) return pageError(res, 400, 'Некорректный отзыв');
        const [result] = await pool.query("UPDATE events SET review_text = ?, review_author_id = ?, review_created_at = NOW() WHERE id = ? AND status = 'COMPLETED'", [review, actor.id, event.id]);
        if (!result.affectedRows) return pageError(res, 409, 'Статус мероприятия изменился');
        workspaceRedirect(req, res, { event: event.id, scope: 'archive' });
    } catch (error) { pageError(res, 500, 'Ошибка сервера'); }
});

app.get('/reviews', requirePageAuth, async (req, res) => {
    workspaceRedirect(req, res, { scope: 'reviews' });
});

app.post('/events/cancel/:id', requirePageAuth, requirePermission('cancel_event'), async (req, res) => {
    const reason = String(req.body.cancel_reason || '').trim().slice(0, 500) || 'Причина не указана';
    try {
        const event = await getEvent(req.params.id);
        if (!event || !['APPROVED', 'WAITING_ADMIN'].includes(event.status)) return pageError(res, 400, 'Мероприятие нельзя отменить');
        const [update] = await pool.query("UPDATE events SET status = 'CANCELED', cancel_reason = ?, canceled_by = ?, canceled_at = NOW() WHERE id = ? AND status = ?", [reason, user(req).id, event.id, event.status]);
        if (update.affectedRows !== 1) return pageError(res, 409, 'Статус мероприятия изменился. Обновите карточку.');
        await createNotification(event.created_by, event.id, 'canceled', `Мероприятие «${event.title}» отменено. Причина: ${reason}`);
        const [participants] = await pool.query('SELECT user_id FROM event_participants WHERE event_id = ?', [event.id]);
        await Promise.all(participants.filter((item) => item.user_id !== event.created_by).map((item) => createNotification(item.user_id, event.id, 'canceled', `Мероприятие «${event.title}» отменено. Причина: ${reason}`)));
        await notifyAdmins(event.id, 'canceled', `Мероприятие «${event.title}» отменено администратором ${user(req).name}.`, [user(req).id, event.created_by, ...participants.map(item => item.user_id)]);
        await requestGoogleCalendarSyncForEventChange();
        workspaceRedirect(req, res, { event: event.id, scope: 'archive' });
    } catch (error) { pageError(res, 500, 'Ошибка сервера'); }
});

app.get('/notifications/all', requirePageAuth, async (req, res) => {
    workspaceRedirect(req, res, { panel: 'notifications' });
});

app.post('/notifications/mark-all-read', requirePageAuth, async (req, res) => {
    await pool.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [user(req).id]);
    workspaceRedirect(req, res, { panel: 'notifications' });
});

app.post('/notifications/mark-read/:id', requireApiAuth, async (req, res) => {
    await pool.query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [Number(req.params.id), user(req).id]);
    res.json({ success: true });
});

// Rolling periods include the whole current school day, even for viewers abroad.
export function analyticsPeriod(period, now = new Date()) {
    const to = moscowSqlDateTime(now).slice(0, 10);
    const start = new Date(to + 'T00:00:00Z');
    if (period === 'week') start.setUTCDate(start.getUTCDate() - 6);
    else if (period !== 'all') {
        const day = start.getUTCDate();
        start.setUTCMonth(start.getUTCMonth() - ({ month: 1, quarter: 3, year: 12 })[period], 1);
        const last = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
        start.setUTCDate(Math.min(day, last) + 1);
    }
    return { from: start.toISOString().slice(0, 10), to };
}

app.get('/api/analytics', requireApiAuth, requirePermission('view_analytics'), async (req, res) => {
    try {
        const events = await getEvents();
        const canSeeAll = user(req).type === 5;
        const period = String(req.query.period || 'month');
        if (!['week', 'month', 'quarter', 'year', 'all'].includes(period)) return apiError(res, 400, 'Некорректный период');
        const { from, to } = analyticsPeriod(period);
        const filtered = events.filter((event) => {
            if (!['APPROVED', 'COMPLETED', 'REJECTED', 'CANCELED'].includes(event.status)) return false;
            const date = eventWallTime(event.start_datetime).slice(0, 10);
            if (period !== 'all' && (date < from || date > to)) return false;
            if (!canSeeAll && Number(event.is_admin_event) && !sameUserId(event.created_by, user(req).id)) return false;
            if (!canSeeAll && !sameUserId(event.created_by, user(req).id) && !parseIdList(event.responsible_ids).some((id) => sameUserId(id, user(req).id))) return false;
            if (req.query.type && req.query.type !== 'all' && Number(req.query.type) !== Number(event.event_type_id)) return false;
            if (canSeeAll && req.query.teacher && req.query.teacher !== 'all' && Number(req.query.teacher) !== Number(event.created_by)) return false;
            return true;
        });
        const participantEvents = await participantsByEvent(filtered.map(event => event.id));
        const people = userNameMap(await getActiveUsersByIds([...participantEvents.values()].flat().concat(filtered.map((event) => event.created_by), filtered.flatMap((event) => parseIdList(event.responsible_ids)))));
        const totals = {
            total_events: filtered.length,
            approved_count: filtered.filter((event) => event.status === 'APPROVED').length,
            rejected_count: filtered.filter((event) => event.status === 'REJECTED').length,
            canceled_count: filtered.filter((event) => event.status === 'CANCELED').length,
            total_participants: new Set(filtered.flatMap((event) => participantEvents.get(event.id) || [])).size
        };
        const countBy = (values, key) => [...values.entries()].map(([id, count]) => ({ id: Number(id), name: people.get(Number(id))?.name || `Пользователь #${id}`, [key]: count }));
        const created = new Map();
        filtered.forEach((event) => created.set(event.created_by, (created.get(event.created_by) || 0) + 1));
        const participation = new Map();
        filtered.forEach((event) => (participantEvents.get(event.id) || []).forEach((id) => participation.set(id, (participation.get(id) || 0) + 1)));
        const teachers = countBy(new Map([...created].filter(([id]) => [2, 3, 4].includes(people.get(Number(id))?.type))), 'created_events').map((row) => ({ ...row, participations: participation.get(row.id) || 0 })).sort((a, b) => b.created_events - a.created_events).slice(0, 10);
        const students = countBy(new Map([...participation].filter(([id]) => people.get(Number(id))?.type === 1)), 'participations').map((row) => ({ ...row, created_events: created.get(row.id) || 0, class_name: people.get(row.id)?.kaf_name || '' })).sort((a, b) => b.participations - a.participations).slice(0, 10);
        const classStats = new Map();
        filtered.forEach((event) => (participantEvents.get(event.id) || []).forEach((id) => {
            const className = people.get(Number(id))?.kaf_name;
            if (!className) return;
            const value = classStats.get(className) || { name: className, events: new Set(), participants: new Set() };
            value.events.add(event.id); value.participants.add(Number(id)); classStats.set(className, value);
        }));
        const responsibleCounts = new Map();
        filtered.forEach((event) => parseIdList(event.responsible_ids).forEach((id) => responsibleCounts.set(id, (responsibleCounts.get(id) || 0) + 1)));
        const typeCounts = new Map(); filtered.forEach((event) => typeCounts.set(event.type_name || 'Без типа', (typeCounts.get(event.type_name || 'Без типа') || 0) + 1));
        const timelineCounts = new Map(); filtered.forEach((event) => { const date = eventWallTime(event.start_datetime).slice(0, 10); timelineCounts.set(date, (timelineCounts.get(date) || 0) + 1); });
        const classes = [...classStats.values()].map((item) => ({ name: item.name, events_count: item.events.size, participants_count: item.participants.size })).sort((a, b) => b.events_count - a.events_count).slice(0, 10);
        const responsible = countBy(responsibleCounts, 'responsible_count').sort((a, b) => b.responsible_count - a.responsible_count).slice(0, 10);
        res.json({ totals, teachers, classes, event_types: [...typeCounts].map(([type_name, count]) => ({ type_name, count })), timeline: [...timelineCounts].map(([date, count]) => ({ date, count })), students, responsible, organizers: countBy(created, 'created_events').sort((a, b) => b.created_events - a.created_events).slice(0, 10) });
    } catch (error) { apiError(res, 500, 'Ошибка сервера'); }
});

app.use((error, req, res, next) => {
    mlog('[ERROR]', 'Неперехваченная ошибка', error.code || error.message);
    if (res.headersSent) return next(error);
    res.status(500).send('Ошибка сервера');
});

const PORT = Number(process.env.PORT || 3000);
const listenOptions = { port: PORT };
if (process.env.HOST) listenOptions.host = process.env.HOST;
if (process.env.NODE_ENV !== 'test') {
    app.listen(listenOptions, () => mlog(`Calendar started on http://${listenOptions.host || 'localhost'}:${PORT}`));
}

export { app, parseCsvSnapshot, sourceDateToIso, YEAR_PLAN_IMPORT, normalizedEventStatus };
