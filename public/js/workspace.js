(() => {
    const VIEWS = {
        calendar: ['Календарь мероприятий', ''],
        mine: ['Созданные мной', 'Созданные вами события и записи, требующие внимания.'],
        children: ['События детей', 'Расписание, события и записи ваших детей.'],
        moderation: ['Модерация', 'Заявки ждут решения администратора. Первое решение окончательно.'],
        history: ['История мероприятий', 'Завершённые, отменённые и отклонённые события.'],
        reviews: ['Отзывы', 'Итоги завершённых мероприятий от организаторов.'],
        analytics: ['Аналитика', 'Динамика активности и участия в мероприятиях.'],
        import: ['Импорт годового графика', 'Проверьте CSV-снимок перед созданием заявок на модерацию.'],
        settings: ['Настройки календаря', 'Справочники календаря и доступные значения.'],
        'google-calendar': ['Google Calendar', 'Подключите отдельный календарь и управляйте безопасной синхронизацией мероприятий.'],
        notifications: ['Уведомления', 'Все решения, напоминания и изменения по вашим событиям.']
    };
    const LEGACY_VIEWS = { all: 'calendar', archive: 'history' };
    const DEFAULT_FILTERS = { search: '', status: 'all', type: 'all', from: '', to: '', sort: 'start_asc' };
    const compactWorkspace = window.matchMedia('(max-width: 760px)');
    const state = {
        bootstrap: null,
        formOptions: null,
        view: 'calendar',
        audience: 'all',
        filters: { ...DEFAULT_FILTERS },
        filtersExpanded: false,
        page: 1,
        charts: {},
        calendar: null,
        calendarDate: '',
        selectedModerationEvent: null
    };

    const escapeHtml = (value) => window.calendarUI?.escapeHtml?.(value) || String(value ?? '');
    const formatDate = (value) => window.calendarUI?.formatDate?.(value) || String(value || '');
    const schoolDateTime = (value) => window.calendarUI.schoolDateTime(value);
    const schoolToday = () => schoolDateTime(new Date()).slice(0, 10);
    const shortMonths = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
    const request = (url, options = {}) => window.appUI?.request(url, options);
    const formRequest = (url, payload = {}) => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const jsonRequest = (url, method, payload = {}) => request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const dialog = (id) => document.getElementById(id);
    const openDialog = (id, opener) => window.appUI?.openDialog(id, opener);
    const closeDialog = (id) => window.appUI?.closeDialog(id);
    const root = () => document.getElementById('workspaceRoot');
    const content = () => document.getElementById('workspaceContent');
    const can = (permission) => Boolean(state.bootstrap?.user?.permissions?.[permission]);
    const draftKey = () => `calendar:composer:${Number(state.bootstrap?.user?.id || 0)}`;

    function notify(message, tone = 'success') {
        const region = document.getElementById('toastRegion');
        if (!region) return;
        const toast = document.createElement('div');
        toast.className = `app-toast app-toast-${tone}`;
        toast.textContent = message;
        region.append(toast);
        setTimeout(() => toast.remove(), 5000);
    }

    function urlState() {
        const url = new URL(window.location.href);
        const legacy = url.searchParams.get('scope') || url.searchParams.get('panel');
        const child = state.bootstrap?.selected_child;
        const rawView = child ? 'children' : url.searchParams.get('view') || LEGACY_VIEWS[legacy] || legacy || state.bootstrap?.default_view || 'calendar';
        const allowed = Boolean(child) || rawView === 'calendar' || state.bootstrap?.navigation?.some((item) => item.view === rawView);
        const view = allowed && VIEWS[rawView] ? rawView : 'calendar';
        const date = url.searchParams.get('date') || '';
        const parsedDate = new Date(`${date}T00:00:00Z`);
        return {
            view: VIEWS[view] ? view : 'calendar',
            audience: url.searchParams.get('audience') === 'mine' ? 'mine' : 'all',
            date: !Number.isNaN(parsedDate.valueOf()) && parsedDate.toISOString().slice(0, 10) === date ? date : '',
            event: url.searchParams.get('event'),
            compose: url.searchParams.get('compose'),
            filters: {
                search: url.searchParams.get('search') || '',
                status: url.searchParams.get('status') || 'all',
                type: url.searchParams.get('type') || 'all',
                from: url.searchParams.get('from') || '',
                to: url.searchParams.get('to') || '',
                sort: url.searchParams.get('sort') || 'start_asc'
            }
        };
    }

    function setURL(next = {}, { replace = false } = {}) {
        const url = new URL(window.location.href);
        Object.entries(next).forEach(([key, value]) => {
            if (value == null || value === '' || value === 'all') url.searchParams.delete(key);
            else url.searchParams.set(key, String(value));
        });
        url.searchParams.delete('scope');
        url.searchParams.delete('panel');
        window.history[replace ? 'replaceState' : 'pushState']({}, '', `${url.pathname}${url.search}`);
    }

    function updateNavigation() {
        document.querySelectorAll('[data-workspace-view]').forEach((link) => {
            const active = link.dataset.workspaceView === state.view;
            link.classList.toggle('is-active', active);
            if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
            if (!['moderation', 'notifications'].includes(link.dataset.workspaceView) || !link.closest('nav, .app-topbar')) return;
            const count = Number(link.dataset.workspaceView === 'moderation' ? state.bootstrap?.counts?.pending : state.bootstrap?.unread_count) || 0;
            const mobile = link.classList.contains('app-mobile-nav-link');
            const badgeClass = link.classList.contains('app-topbar-notifications') ? 'app-unread' : 'app-nav-count';
            let badge = link.querySelector(mobile ? 'b' : '.' + badgeClass);
            if (!count) { badge?.remove(); return; }
            if (!badge) {
                badge = document.createElement(mobile ? 'b' : 'span');
                if (!mobile) badge.className = badgeClass;
                link.append(badge);
            }
            badge.textContent = String(count);
        });
    }

    function renderHeader() {
        const [title, summary] = VIEWS[state.view] || VIEWS.calendar;
        root().dataset.view = state.view;
        const titleNode = document.getElementById('workspaceTitle');
        const summaryNode = document.getElementById('workspaceSummary');
        if (titleNode) titleNode.textContent = title;
        if (summaryNode) summaryNode.textContent = state.bootstrap?.selected_child?.name || summary;
        const actions = document.getElementById('workspaceActions');
        if (!actions) return;
        const create = !state.bootstrap?.selected_child && can('create_event') ? '<button class="app-btn app-btn-primary" type="button" data-compose="create">Создать мероприятие</button>' : '';
        const contextual = state.view === 'notifications' && state.bootstrap?.unread_count
            ? '<button class="app-btn app-btn-secondary" type="button" data-mark-notifications>Прочитать всё</button>'
            : '';
        actions.innerHTML = `${contextual}${create}`;
    }

    function renderOverview() {
        const overview = document.getElementById('workspaceOverview');
        if (!overview || !state.bootstrap) return;
        const counts = state.bootstrap.counts || {};
        const pending = Number(counts.pending || 0);
        if (['analytics', 'settings', 'import', 'google-calendar', 'notifications'].includes(state.view) || (state.audience === 'mine' && (state.view === 'calendar' || state.bootstrap?.selected_child))) { overview.innerHTML = ''; return; }
        const cards = state.view === 'moderation'
            ? [['Ожидают решения', pending], ['Опубликовано', counts.approved || 0], ['В истории', counts.archive || 0]]
            : [['Доступно', counts.all || 0], ['Опубликовано', counts.approved || 0], ['На модерации', pending], ['В истории', counts.archive || 0]];
        overview.innerHTML = `<div class="app-stat-grid${cards.length === 3 ? ' app-stat-grid-three' : ''}">${cards.map(([label, value]) => `<div class="app-stat"><span class="app-stat-label">${label}</span><span class="app-stat-value">${Number(value)}</span></div>`).join('')}</div>`;
    }

    function filterButtonLabel() {
        const keys = state.view === 'calendar' ? ['status', 'type'] : ['status', 'type', 'sort'];
        const applied = keys.filter((key) => state.filters[key] !== DEFAULT_FILTERS[key]).length;
        return applied ? `Фильтры (${applied})` : 'Фильтры';
    }

    function filterMarkup() {
        const types = state.bootstrap?.types || [];
        const quickFilters = state.view === 'calendar' || state.view === 'mine' || state.view === 'children';
        const selectedAudience = state.view === 'calendar' || state.bootstrap?.selected_child ? state.audience : null;
        return `${quickFilters ? `<div class="calendar-audience-filter" role="group" aria-label="Мероприятия по участию">
            <button type="button" data-audience="all" aria-pressed="${selectedAudience === 'all'}">Все мероприятия</button>
            <button type="button" data-audience="mine" aria-pressed="${selectedAudience === 'mine'}">Мои мероприятия</button>
        </div>` : ''}<section class="app-filter-bar app-event-filters" aria-label="Фильтры событий">
            <label class="app-field app-event-search"><span class="app-label">Поиск</span><input class="app-input" type="search" data-filter="search" value="${escapeHtml(state.filters.search)}" placeholder="Название или место"></label>
            <button class="app-btn app-btn-secondary app-filter-toggle" type="button" aria-controls="eventFilterOptions" aria-expanded="${state.filtersExpanded}" data-toggle-filters>${filterButtonLabel()}</button>
            <div class="app-filter-options" id="eventFilterOptions">
                <label class="app-field"><span class="app-label">Статус</span><select class="app-select" data-filter="status"><option value="all">Все статусы</option><option value="APPROVED">Опубликованные</option><option value="WAITING_ADMIN">На модерации</option><option value="REJECTED">Отклонённые</option><option value="CANCELED">Отменённые</option><option value="COMPLETED">Завершённые</option></select></label>
                <label class="app-field"><span class="app-label">Тип</span><select class="app-select" data-filter="type"><option value="all">Все типы</option>${types.map((type) => `<option value="${Number(type.id)}">${escapeHtml(type.name)}</option>`).join('')}</select></label>
                ${state.view === 'calendar' ? '' : '<label class="app-field"><span class="app-label">Порядок</span><select class="app-select" data-filter="sort"><option value="start_asc">Сначала ближайшие</option><option value="start_desc">Сначала поздние</option><option value="title">По названию</option></select></label>'}
                <button class="app-btn app-btn-secondary" type="button" data-reset-filters>Сбросить</button>
            </div>
        </section>`;
    }

    function selectFilters(container) {
        ['status', 'type', 'sort'].forEach((key) => {
            const field = container.querySelector(`[data-filter="${key}"]`);
            if (field) field.value = state.filters[key] || 'all';
        });
    }

    function statusClass(status) { return String(status || 'DRAFT').toLowerCase().replace('_admin', ''); }
    function statusText(status) { return window.calendarUI?.status?.[status]?.text || 'Черновик'; }
    function eventRow(event, { selected = false } = {}) {
        const child = event.child_name ? `<span class="app-row-meta">${escapeHtml(event.child_name)}</span>` : '';
        return `<button type="button" class="app-event-row${selected ? ' is-selected' : ''}" data-open-event="${Number(event.id)}">
            <span class="app-status-dot app-status-dot-${statusClass(event.status)}" aria-hidden="true"></span>
            <span class="app-event-row-main"><strong>${escapeHtml(event.title)}</strong><span>${formatDate(event.start_datetime)}${event.location ? ` · ${escapeHtml(event.location)}` : ''}</span></span>
            <span class="app-event-row-side"><span class="app-status app-status-${statusClass(event.status)}">${statusText(event.status)}</span>${child}</span>
        </button>`;
    }

    function calendarApprovalQueueMarkup(data) {
        const items = data.items || [];
        const total = Number(data.total || 0);
        if (!items.length) return '';
        const rows = items.map((event) => `<article class="calendar-approval-item">
            <button class="calendar-approval-open" type="button" data-open-event="${Number(event.id)}">
                <span><strong>${escapeHtml(event.title)}</strong><small>${formatDate(event.start_datetime)}${event.creator_name ? ` · ${escapeHtml(event.creator_name)}` : ''}</small></span>
                <span class="calendar-approval-arrow" aria-hidden="true">›</span>
            </button>
        </article>`).join('');
        return `<div class="calendar-approval-head"><div><h2>На модерации</h2><p>Для публикации достаточно подтверждения одного администратора.</p></div><span class="app-nav-count">${total}</span></div><div class="calendar-approval-list">${rows}</div><div class="calendar-approval-more"><a class="app-btn app-btn-secondary" href="/?view=moderation" data-workspace-view="moderation">Открыть очередь</a></div>`;
    }

    async function renderCalendarApprovalQueue() {
        const queue = document.getElementById('calendarApprovalQueue');
        if (!queue || !can('moderate_event') || state.audience === 'mine') return;
        try {
            const data = await request('/api/workspace/events?view=moderation&status=WAITING_ADMIN&page=1&page_size=6&sort=start_asc');
            if (!queue.isConnected || state.audience === 'mine') return;
            const markup = calendarApprovalQueueMarkup(data);
            queue.hidden = !markup;
            queue.innerHTML = markup;
        } catch (error) {
            if (!queue.isConnected || state.audience === 'mine') return;
            queue.hidden = false;
            queue.innerHTML = '<p class="app-help">Не удалось загрузить заявки, ожидающие решения. Обновите страницу или откройте модерацию.</p>';
        }
    }

    function emptyMarkup(title = 'Ничего не найдено', text = 'Попробуйте изменить фильтры или вернитесь позже.') {
        return `<section class="app-empty"><h2>${title}</h2><p>${text}</p></section>`;
    }

    async function fetchEvents({ page = 1, pageSize = 30, view = state.view } = {}) {
        const params = new URLSearchParams({ view, page: String(page), page_size: String(pageSize), ...state.filters });
        if (state.bootstrap?.selected_child) params.set('child_id', state.bootstrap.selected_child.id);
        if (state.bootstrap?.selected_child && state.audience === 'mine') params.set('audience', 'mine');
        return request(`/api/workspace/events?${params}`);
    }

    function paginationMarkup({ total, page, page_size: pageSize }) {
        const pages = Math.ceil(total / pageSize);
        if (pages <= 1) return '';
        return `<nav class="app-pagination" aria-label="Страницы списка">
            <button type="button" class="app-btn app-btn-secondary" data-list-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Назад</button>
            <span>Стр. ${page} из ${pages}</span>
            <button type="button" class="app-btn app-btn-secondary" data-list-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>Далее</button>
        </nav>`;
    }

    function upcomingRow(event) {
        const dateTime = schoolDateTime(event.start_datetime);
        const month = shortMonths[Number(dateTime.slice(5, 7)) - 1];
        return `<button type="button" class="calendar-upcoming-row" data-open-event="${Number(event.id)}">
            <time class="calendar-upcoming-date" datetime="${dateTime}" aria-label="${escapeHtml(formatDate(event.start_datetime))}"><strong>${Number(dateTime.slice(8, 10))}</strong><span>${month}</span></time>
            <span class="calendar-upcoming-copy"><strong>${escapeHtml(event.title)}</strong><small>${dateTime.slice(11, 16)}${event.location ? ` · ${escapeHtml(event.location)}` : ''}</small></span>
        </button>`;
    }

    let upcomingRevision = 0;
    async function renderUpcomingEvents() {
        const list = document.getElementById('calendarUpcoming');
        if (!list) return;
        const revision = ++upcomingRevision;
        const { search, status, type } = state.filters;
        const params = new URLSearchParams({ view: 'calendar', from: schoolToday(), page_size: '5', sort: 'start_asc', search,
            status: status === 'all' ? 'APPROVED' : status, type });
        if (state.audience === 'mine') params.set('audience', 'mine');
        list.setAttribute('aria-busy', 'true');
        try {
            const data = await request(`/api/workspace/events?${params}`);
            if (!list.isConnected || revision !== upcomingRevision) return;
            const items = data.items.filter((event) => schoolDateTime(event.start_datetime));
            if (!items.length) {
                list.innerHTML = '<p class="app-help calendar-upcoming-empty">Ближайших мероприятий по этим фильтрам нет.</p>';
                return;
            }
            const date = schoolDateTime(items[0].start_datetime).slice(0, 10);
            list.innerHTML = `<div class="calendar-upcoming-list">${items.map(upcomingRow).join('')}</div>
                <button type="button" class="app-btn app-btn-secondary calendar-upcoming-jump" data-calendar-date="${date}">К ближайшей дате <span aria-hidden="true">›</span></button>`;
        } catch {
            if (list.isConnected && revision === upcomingRevision) {
                list.innerHTML = '<p class="app-help calendar-upcoming-empty">Не удалось загрузить ближайшие мероприятия.</p><button class="app-btn app-btn-secondary" type="button" data-calendar-retry>Повторить</button>';
            }
        } finally {
            if (revision === upcomingRevision) list.removeAttribute('aria-busy');
        }
    }

    async function renderCalendar() {
        const area = content();
        area.innerHTML = `${filterMarkup()}<div class="calendar-stack">
            <section class="calendar-approval-queue app-surface" id="calendarApprovalQueue" aria-live="polite" hidden></section>
            <section class="calendar-workspace" aria-label="Расписание"><div class="calendar-workspace-grid">
                <aside class="app-surface app-agenda" aria-labelledby="calendarUpcomingTitle">
                    <h2 id="calendarUpcomingTitle">Ближайшие мероприятия</h2>
                    <div id="calendarUpcoming"><p class="app-help calendar-upcoming-empty">Загрузка…</p></div>
                </aside>
                <div class="app-surface app-surface-pad app-calendar-panel" tabindex="-1" aria-label="Календарь по датам">
                    <div class="app-alert app-alert-danger calendar-fetch-error" id="calendarFetchError" role="alert" hidden>
                        <span>Не удалось загрузить мероприятия за этот период.</span>
                        <button class="app-btn app-btn-secondary" type="button" data-calendar-retry>Повторить</button>
                    </div>
                    <div id="calendar"></div>
                </div>
            </div></section>
        </div>`;
        selectFilters(area);
        const errorBanner = document.getElementById('calendarFetchError');
        state.calendar?.destroy();
        state.calendar = window.calendarUI?.mountCalendar(document.getElementById('calendar'), {
            view: state.view, filters: state.filters, initialDate: state.calendarDate, getAudience: () => state.audience,
            onFetchState: (loaded) => { errorBanner.hidden = loaded; },
            onDateChange: (date) => {
                state.calendarDate = date;
                setURL({ date: date === schoolToday() ? '' : date }, { replace: true });
            }
        }) || null;
        window.calendar = state.calendar;
        await Promise.all([renderUpcomingEvents(), renderCalendarApprovalQueue()]);
    }

    async function renderList() {
        const area = content();
        area.innerHTML = `${filterMarkup()}<section class="app-surface app-list-surface" id="eventList"></section>`;
        selectFilters(area);
        await renderEventResults();
    }

    async function renderModeration() {
        const area = content();
        state.selectedModerationEvent = null;
        area.innerHTML = `${filterMarkup()}<section class="moderation-workspace"><div class="app-surface moderation-queue" id="moderationQueue"></div><aside class="app-surface moderation-detail" id="moderationDetail">${moderationPlaceholder()}</aside></section>`;
        selectFilters(area);
        await renderEventResults();
    }

    function moderationPlaceholder() {
        return '<div class="moderation-placeholder"><h2>Выберите заявку</h2></div>';
    }

    let resultsRevision = 0;
    async function renderEventResults({ focusResults = false } = {}) {
        const moderation = state.view === 'moderation';
        const list = document.getElementById(moderation ? 'moderationQueue' : 'eventList');
        if (!list) return;
        const revision = ++resultsRevision;
        if (moderation) closeModeration();
        list.setAttribute('aria-busy', 'true');
        list.innerHTML = '<div class="app-modal-loading"><span class="app-spinner" aria-hidden="true"></span><div>Загрузка…</div></div>';
        try {
            const data = await fetchEvents({ page: state.page });
            if (!list.isConnected || revision !== resultsRevision) return;
            if (data.total > 0 && !data.items.length && state.page > 1) {
                state.page = Math.ceil(data.total / data.page_size);
                return renderEventResults({ focusResults });
            }
            const heading = moderation ? `Заявок в очереди: ${data.total}` : `Найдено: ${data.total}`;
            const empty = moderation && Object.keys(DEFAULT_FILTERS).every((key) => state.filters[key] === DEFAULT_FILTERS[key])
                ? emptyMarkup('Заявок нет', 'Все доступные заявки обработаны.') : emptyMarkup();
            list.innerHTML = data.items.length ? `<h2 class="app-list-head">${heading}</h2><div class="app-event-list">${data.items.map((event) => eventRow(event)).join('')}</div>${paginationMarkup(data)}` : empty;
            if (focusResults) list.querySelector('[data-open-event]')?.focus();
            if (data.items.length && moderation && !compactWorkspace.matches) selectModeration(data.items[0].id);
        } catch (error) {
            if (revision === resultsRevision) list.innerHTML = `<div class="app-alert app-alert-danger">${escapeHtml(error.message || 'Не удалось загрузить события.')}</div>`;
        } finally {
            if (revision === resultsRevision) list.removeAttribute('aria-busy');
        }
    }

    function closeModeration({ restoreFocus = false } = {}) {
        const eventId = state.selectedModerationEvent;
        state.selectedModerationEvent = null;
        const detail = document.getElementById('moderationDetail');
        if (!detail) return;
        detail.classList.remove('is-open');
        detail.innerHTML = moderationPlaceholder();
        const selected = document.querySelector('#moderationQueue .is-selected');
        selected?.classList.remove('is-selected');
        if (restoreFocus && eventId) selected?.focus();
    }

    async function selectModeration(eventId, opener) {
        state.selectedModerationEvent = Number(eventId);
        const detail = document.getElementById('moderationDetail');
        if (!detail) return window.openEventModal?.(eventId);
        const back = '<button class="app-btn app-btn-quiet moderation-back" type="button" data-close-moderation>← К очереди</button>';
        const body = document.createElement('div');
        detail.classList.add('is-open');
        detail.innerHTML = back;
        detail.append(body);
        body.innerHTML = '<div class="app-modal-loading" role="status"><span class="app-spinner" aria-hidden="true"></span><div>Загрузка заявки…</div></div>';
        document.querySelectorAll('#moderationQueue [data-open-event]').forEach((row) => row.classList.toggle('is-selected', Number(row.dataset.openEvent) === state.selectedModerationEvent));
        if (opener && compactWorkspace.matches) detail.querySelector('[data-close-moderation]').focus();
        try {
            const event = await request(`/api/events/${encodeURIComponent(eventId)}`);
            const actions = event.can_approve_assigned && event.status === 'WAITING_ADMIN'
                ? `<div class="app-actions-row moderation-actions"><button class="app-btn app-btn-primary" type="button" data-workspace-command="approve" data-event-id="${Number(event.id)}" data-approval-id="${Number(event.assigned_approval_id)}">Подтвердить</button><button class="app-btn app-btn-danger" type="button" data-workspace-command="reject" data-event-id="${Number(event.id)}" data-approval-id="${Number(event.assigned_approval_id)}">Отклонить</button></div>` : '';
            body.innerHTML = `<div class="moderation-detail-head"><div><span class="app-status app-status-${statusClass(event.status)}">${statusText(event.status)}</span><h2>${escapeHtml(event.title)}</h2></div><button class="app-btn app-btn-secondary" type="button" data-open-event="${Number(event.id)}">Все детали</button></div><dl class="app-detail-list"><div><dt>Когда</dt><dd>${formatDate(event.start_datetime)}</dd></div><div><dt>Организатор</dt><dd>${escapeHtml(event.creator_name || 'Неизвестен')}</dd></div><div><dt>Аудитория</dt><dd>${escapeHtml(event.audience_name || 'Не указана')}</dd></div>${event.description ? `<div><dt>Описание</dt><dd>${escapeHtml(event.description)}</dd></div>` : ''}</dl>${actions}`;
        } catch (error) { body.innerHTML = `<div class="app-alert app-alert-danger" role="alert">${escapeHtml(error.message || 'Не удалось загрузить заявку.')}</div>`; }
    }

    function analyticsMarkup() {
        const types = state.bootstrap?.types || [];
        const teachers = state.bootstrap?.teachers || [];
        return `<section class="app-filter-bar"><label class="app-field"><span class="app-label">Период</span><select class="app-select" id="analyticsPeriod"><option value="week">Неделя</option><option value="month" selected>Месяц</option><option value="quarter">Квартал</option><option value="year">Год</option><option value="all">Всё время</option></select></label><label class="app-field"><span class="app-label">Тип</span><select class="app-select" id="analyticsType"><option value="all">Все типы</option>${types.map((type) => `<option value="${Number(type.id)}">${escapeHtml(type.name)}</option>`).join('')}</select></label>${teachers.length ? `<label class="app-field"><span class="app-label">Организатор</span><select class="app-select" id="analyticsTeacher"><option value="all">Все организаторы</option>${teachers.map((teacher) => `<option value="${Number(teacher.id)}">${escapeHtml(teacher.name)}</option>`).join('')}</select></label>` : ''}</section><section class="app-stat-grid" id="analyticsStats"><div class="app-stat"><span class="app-stat-label">Всего</span><span class="app-stat-value">—</span></div><div class="app-stat"><span class="app-stat-label">Утверждено</span><span class="app-stat-value">—</span></div><div class="app-stat"><span class="app-stat-label">Участников</span><span class="app-stat-value">—</span></div></section><section class="app-chart-grid"><article class="app-surface app-chart-panel"><h2>Активность педагогов</h2><canvas id="analyticsTeachers"></canvas></article><article class="app-surface app-chart-panel"><h2>Типы мероприятий</h2><canvas id="analyticsTypes"></canvas></article><article class="app-surface app-chart-panel"><h2>Динамика</h2><canvas id="analyticsTimeline"></canvas></article></section><section class="app-surface app-surface-pad"><h2 class="app-section-title">Топ организаторов</h2><div id="analyticsOrganizers"></div></section>`;
    }

    function drawChart(id, type, labels, datasets) {
        if (!window.Chart) return;
        state.charts[id]?.destroy();
        const canvas = document.getElementById(id); if (!canvas) return;
        state.charts[id] = new Chart(canvas.getContext('2d'), { type, data: { labels, datasets }, options: { responsive: true, maintainAspectRatio: true, plugins: { legend: { position: 'top' } }, scales: type === 'doughnut' ? {} : { y: { beginAtZero: true } } } });
    }

    function resultsTable(rows) {
        if (!rows?.length) return '<p class="app-help">Нет данных за выбранный период.</p>';
        return `<div class="app-table-wrap"><table class="app-table"><thead><tr><th>Организатор</th><th>Создано</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escapeHtml(row.name)}</td><td>${Number(row.created_events || 0)}</td></tr>`).join('')}</tbody></table></div>`;
    }

    async function loadAnalytics() {
        try {
            const query = new URLSearchParams({ period: document.getElementById('analyticsPeriod')?.value || 'month', type: document.getElementById('analyticsType')?.value || 'all', teacher: document.getElementById('analyticsTeacher')?.value || 'all' });
            const data = await request(`/api/analytics?${query}`);
            document.getElementById('analyticsStats').innerHTML = [['Всего', data.totals.total_events], ['Утверждено', data.totals.approved_count], ['Участников', data.totals.total_participants]].map(([label, value]) => `<div class="app-stat"><span class="app-stat-label">${label}</span><span class="app-stat-value">${Number(value || 0)}</span></div>`).join('');
            drawChart('analyticsTeachers', 'bar', data.teachers.map((item) => item.name), [{ label: 'Создано', data: data.teachers.map((item) => item.created_events), backgroundColor: '#155eef' }]);
            drawChart('analyticsTypes', 'doughnut', data.event_types.map((item) => item.type_name), [{ data: data.event_types.map((item) => item.count), backgroundColor: ['#155eef', '#12b76a', '#f79009', '#d92d20', '#7f56d9', '#475467'] }]);
            drawChart('analyticsTimeline', 'line', data.timeline.map((item) => item.date), [{ label: 'Мероприятий', data: data.timeline.map((item) => item.count), borderColor: '#155eef', backgroundColor: 'rgba(21,94,239,.12)', fill: true, tension: .2 }]);
            document.getElementById('analyticsOrganizers').innerHTML = resultsTable(data.organizers);
        } catch (error) { notify(error.message || 'Не удалось загрузить аналитику.', 'danger'); }
    }

    function settingsMarkup(data) {
        const rows = (title, values) => `<article class="app-surface app-surface-pad"><h2 class="app-section-title">${title}</h2>${values.length ? `<div class="app-table-wrap"><table class="app-table"><tbody>${values.map((item) => `<tr><td><strong>${escapeHtml(item.name)}</strong></td><td>ID ${Number(item.id)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="app-help">Нет данных.</p>'}</article>`;
        return `<section class="settings-list"><p class="app-page-summary">Учётные записи и роли управляются в SSO; здесь доступны только справочники календаря.</p>${rows('Классы', data.classes)}${rows('Кафедры', data.departments)}${rows('Предметы', data.subjects)}${rows('Типы мероприятий', data.event_types)}</section>`;
    }

    function importMarkup() {
        return `<section class="app-surface app-surface-pad import-workspace"><p>Снимок вкладки «26-27» проверяется до записи: созданные карточки попадут на модерацию.</p><label class="app-field"><span class="app-label">CSV-снимок</span><input class="app-input" id="yearPlanCsv" type="file" accept=".csv,text/csv"><span class="app-help">Имя файла должно содержать «26-27».</span></label><button class="app-btn app-btn-primary" type="button" id="previewImport">Проверить снимок</button><section id="importPreview" class="app-section-gap" hidden></section>${titleNormalizationMarkup()}</section>`;
    }
    function titleNormalizationMarkup() {
        return `<section class="app-surface app-surface-pad app-section-gap"><h2 class="app-section-title">Корректировка названий импорта</h2><p class="app-help">Проверяются только однозначные орфографические и регистровые правки; статусы, согласования и аудитории сохраняются.</p><button class="app-btn app-btn-secondary" type="button" id="previewTitleNormalization">Проверить названия</button><div class="app-section-gap" id="titleNormalizationPreview" hidden></div></section>`;
    }
    function initTitleNormalization() {
        const trigger = document.getElementById('previewTitleNormalization');
        const preview = document.getElementById('titleNormalizationPreview');
        trigger?.addEventListener('click', async () => {
            trigger.disabled = true; trigger.textContent = 'Проверяем…';
            try {
                const data = await formRequest('/api/events/import/year-plan/title-normalization/preview', {});
                preview.hidden = false;
                if (data.alreadyApplied) { preview.innerHTML = '<div class="app-alert app-alert-success">Однозначные правки уже применены. Повторно ничего не изменено.</div>'; return; }
                const corrections = data.corrections?.length ? `<div class="app-table-wrap"><table class="app-table"><thead><tr><th>Дата</th><th>Было</th><th>Станет</th></tr></thead><tbody>${data.corrections.map((item) => `<tr><td>${escapeHtml(item.date.split('-').reverse().join('.'))}</td><td>${escapeHtml(item.from)}</td><td>${escapeHtml(item.to)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="app-help">Нет однозначных исправлений.</p>';
                const review = data.editorialReview?.length ? `<h3 class="app-section-title app-section-gap">Нужна редакторская проверка</h3><div class="app-table-wrap"><table class="app-table"><tbody>${data.editorialReview.map((item) => `<tr><td>${escapeHtml(item.date.split('-').reverse().join('.'))}</td><td>${escapeHtml(item.title)}</td><td>${escapeHtml(item.reason)}</td></tr>`).join('')}</tbody></table></div>` : '';
                preview.innerHTML = `<h3 class="app-section-title">Однозначные исправления · ${Number(data.summary.corrections)}</h3><p class="app-help">Источник: ${escapeHtml(data.summary.source)}; SHA-256: ${escapeHtml(data.summary.sha256)}.</p>${corrections}${review}<p class="app-alert app-alert-warning app-section-gap">Подтверждение применит только показанные правки одной транзакцией.</p><button class="app-btn app-btn-warning" type="button" id="commitTitleNormalization">Применить ${Number(data.summary.corrections)} правок</button>`;
                document.getElementById('commitTitleNormalization')?.addEventListener('click', async () => {
                    if (!window.confirm(`Применить ${Number(data.summary.corrections)} проверенных правок названий?`)) return;
                    const button = document.getElementById('commitTitleNormalization'); button.disabled = true; button.textContent = 'Применяем…';
                    try {
                        const result = await formRequest('/api/events/import/year-plan/title-normalization/commit', { expiresAt: data.preview.expiresAt, signature: data.preview.signature });
                        preview.innerHTML = `<div class="app-alert app-alert-success">Исправлено названий: ${Number(result.summary.corrections)}. Статусы и согласования сохранены.</div>`;
                        await refreshBootstrap(); await renderCurrent(); notify('Названия импортированных мероприятий исправлены.');
                    } catch (error) { button.disabled = false; button.textContent = `Применить ${Number(data.summary.corrections)} правок`; notify(error.message || 'Не удалось применить правки.', 'danger'); }
                });
            } catch (error) { preview.hidden = false; preview.innerHTML = `<div class="app-alert app-alert-danger">${escapeHtml(error.message || 'Не удалось проверить названия.')}</div>`; }
            finally { trigger.disabled = false; trigger.textContent = 'Проверить названия'; }
        });
    }

    function initImport() {
        let candidate = null;
        document.getElementById('previewImport')?.addEventListener('click', async () => {
            const file = document.getElementById('yearPlanCsv')?.files?.[0];
            if (!file) return document.getElementById('yearPlanCsv')?.focus();
            const preview = document.getElementById('importPreview');
            try {
                const csv = await file.text();
                const data = await formRequest('/api/events/import/year-plan/preview', { csv, fileName: file.name });
                candidate = { csv, fileName: file.name, preview: data.preview };
                preview.hidden = false;
                preview.innerHTML = `<h2 class="app-section-title">Предпросмотр</h2><p class="app-help">${escapeHtml(data.snapshot.source)} · SHA-256: ${escapeHtml(data.snapshot.sha256)}</p><ul class="app-summary-list">${Object.entries(data.summary).map(([key, value]) => `<li>${escapeHtml(key)}: <strong>${escapeHtml(value)}</strong></li>`).join('')}</ul><p class="app-alert app-alert-warning">После подтверждения заявки будут созданы и отправлены на модерацию.</p><button class="app-btn app-btn-warning" type="button" id="commitImport">Создать мероприятия</button>`;
                document.getElementById('commitImport')?.addEventListener('click', async () => {
                    if (!window.confirm('Создать все проверенные мероприятия?')) return;
                    const result = await formRequest('/api/events/import/year-plan/commit', candidate);
                    preview.innerHTML = `<h2 class="app-section-title">Импорт завершён</h2><p>Создано мероприятий: ${Number(result.summary.events || 0)}.</p>`;
                    await refreshBootstrap();
                    notify('Импорт завершён: заявки отправлены на модерацию.');
                });
            } catch (error) { preview.hidden = false; preview.innerHTML = `<div class="app-alert app-alert-danger">${escapeHtml(error.message || 'Не удалось проверить снимок.')}</div>`; }
        });
        initTitleNormalization();
    }

    function googleSyncStatusLabel(status) {
        return ({
            active: 'Синхронизация активна',
            paused: 'Синхронизация приостановлена',
            reauth_required: 'Нужно переподключить Google',
            error: 'Синхронизация требует внимания',
            disconnected: 'Отключено'
        })[status] || 'Подключение не настроено';
    }

    function googleDateTime(value) {
        if (!value) return '—';
        const parsed = new Date(String(value).replace(' ', 'T'));
        if (Number.isNaN(parsed.getTime())) return String(value);
        return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(parsed);
    }

    function googleCalendarMarkup(data) {
        if (!data.configured) return `<section class="app-surface app-surface-pad"><h2 class="app-section-title">Подключение пока недоступно</h2><p class="app-help">Администратор ещё не настроил OAuth-приложение Google и защищённое хранение токенов. Ваши события и данные Calendar не изменялись.</p></section>`;
        const connection = data.connection;
        if (!connection) return `<section class="app-surface app-surface-pad google-calendar-intro"><h2 class="app-section-title">Ваш отдельный школьный календарь</h2><p class="app-page-summary">Calendar создаст отдельный Google-календарь и будет синхронизировать только утверждённые мероприятия, в которых вы или выбранные дети участвуете. Личные события и другие календари не затрагиваются.</p><ul class="app-summary-list"><li>События с самостоятельной записью появляются после регистрации.</li><li>Отменённые события остаются в календаре с заметной отметкой.</li><li>Значения токенов никогда не показываются и не сохраняются в браузере.</li></ul><a class="app-btn app-btn-primary" href="/integrations/google-calendar/connect">Подключить Google Calendar</a></section>`;
        const schedule = connection.schedule || {};
        const isDaily = Number(schedule.interval_minutes) === 1440;
        const canSync = ['active', 'error'].includes(connection.status);
        const canRetry = ['active', 'error'].includes(connection.status);
        const reconnect = connection.status === 'reauth_required'
            ? '<a class="app-btn app-btn-primary" href="/integrations/google-calendar/connect">Переподключить Google</a>' : '';
        const childControls = (data.children || []).length ? `<fieldset class="app-form-section"><legend>Дети для синхронизации</legend><p class="app-help">Выберите детей, чьи доступные мероприятия будут добавляться в этот Google-календарь.</p>${data.children.map((child) => `<label class="app-check"><input type="checkbox" name="selected_subject_ids" value="${Number(child.id)}"${(connection.selected_subject_ids || []).includes(Number(child.id)) ? ' checked' : ''}><span>${escapeHtml(child.name)}${child.class_name ? ` · ${escapeHtml(child.class_name)}` : ''}</span></label>`).join('')}</fieldset>` : '';
        const runs = (data.runs || []).length ? `<section class="app-surface app-surface-pad app-section-gap"><h2 class="app-section-title">Последние запуски</h2><div class="app-table-wrap"><table class="app-table"><thead><tr><th>Начало</th><th>Источник</th><th>Статус</th><th>Результат</th></tr></thead><tbody>${data.runs.map((run) => `<tr><td>${escapeHtml(googleDateTime(run.started_at))}</td><td>${escapeHtml(({ manual: 'Вручную', schedule: 'По расписанию', event_change: 'Изменение события', reconnect: 'Подключение' })[run.trigger_type] || run.trigger_type)}</td><td>${escapeHtml(({ success: 'Готово', partial: 'Частично', failed: 'Ошибка', running: 'Выполняется' })[run.status] || run.status)}</td><td>${run.error_message ? escapeHtml(run.error_message) : `+${Number(run.created_count)} · ↻${Number(run.updated_count)} · отменено ${Number(run.canceled_count)}`}</td></tr>`).join('')}</tbody></table></div></section>` : '';
        return `<section class="app-surface app-surface-pad google-calendar-status"><div class="app-section-head"><div><h2 class="app-section-title">${escapeHtml(connection.calendar_name)}</h2><p class="app-help">${escapeHtml(connection.account_email)} · ${escapeHtml(googleSyncStatusLabel(connection.status))}</p></div><span class="app-type">${connection.token_present ? 'Разрешение активно' : 'Токен отсутствует'}</span></div><dl class="app-detail-list"><div><dt>Последняя успешная синхронизация</dt><dd>${escapeHtml(googleDateTime(connection.last_sync_at))}</dd></div><div><dt>Следующая сверка</dt><dd>${escapeHtml(googleDateTime(connection.next_sync_at))}</dd></div><div><dt>Часовой пояс</dt><dd>${escapeHtml(schedule.time_zone || 'Europe/Moscow')}</dd></div></dl>${connection.last_error ? `<div class="app-alert app-alert-warning">${escapeHtml(connection.last_error)}</div>` : ''}<div class="app-actions-row"><a class="app-btn app-btn-secondary" target="_blank" rel="noopener noreferrer" href="${escapeHtml(connection.calendar_url)}">Открыть календарь</a>${canRetry ? '<button class="app-btn app-btn-secondary" type="button" data-google-sync>Синхронизировать сейчас</button>' : ''}${reconnect}<button class="app-btn app-btn-danger" type="button" data-google-disconnect>Отключить</button></div></section><form class="app-surface app-surface-pad app-section-gap" id="googleCalendarSettings"><h2 class="app-section-title">Расписание и участие</h2><label class="app-check"><input type="checkbox" name="sync_enabled"${canSync ? ' checked' : ''}><span>Выполнять синхронизацию</span></label><div class="app-two-col"><label class="app-field"><span class="app-label">Контрольная сверка</span><select class="app-select" name="sync_interval_minutes"><option value="15"${Number(schedule.interval_minutes) === 15 ? ' selected' : ''}>Каждые 15 минут</option><option value="60"${Number(schedule.interval_minutes) === 60 ? ' selected' : ''}>Каждый час</option><option value="180"${Number(schedule.interval_minutes) === 180 ? ' selected' : ''}>Каждые 3 часа</option><option value="480"${Number(schedule.interval_minutes) === 480 ? ' selected' : ''}>Каждые 8 часов</option><option value="1440"${isDaily ? ' selected' : ''}>Раз в день</option></select></label><label class="app-field" data-google-daily${isDaily ? '' : ' hidden'}><span class="app-label">Время ежедневной сверки</span><input class="app-input" type="time" name="daily_sync_time" value="${escapeHtml(schedule.daily_time || '09:00')}"></label></div><p class="app-help">Изменения в Calendar ставятся на синхронизацию сразу; это расписание выполняет контрольную сверку.</p>${childControls}<footer class="app-form-actions"><button class="app-btn app-btn-primary" type="submit">Сохранить настройки</button></footer></form>${runs}`;
    }

    async function renderGoogleCalendar() {
        const area = content();
        area.innerHTML = '<div class="app-modal-loading"><span class="app-spinner" aria-hidden="true"></span><div>Загрузка Google Calendar…</div></div>';
        try {
            const data = await request('/api/integrations/google-calendar');
            area.innerHTML = googleCalendarMarkup(data);
            const form = document.getElementById('googleCalendarSettings');
            if (form && data.connection?.status === 'reauth_required') {
                form.querySelectorAll('input, select, button').forEach((field) => { field.disabled = true; });
                form.insertAdjacentHTML('afterbegin', '<p class="app-alert app-alert-warning">Чтобы изменить настройки, сначала переподключите Google.</p>');
            }
            const interval = form?.querySelector('[name="sync_interval_minutes"]');
            const daily = form?.querySelector('[data-google-daily]');
            interval?.addEventListener('change', () => { if (daily) daily.hidden = Number(interval.value) !== 1440; });
            form?.addEventListener('submit', async (event) => {
                event.preventDefault();
                const submit = form.querySelector('[type="submit"]');
                submit.disabled = true;
                try {
                    const payload = {
                        sync_enabled: Boolean(form.querySelector('[name="sync_enabled"]')?.checked),
                        sync_interval_minutes: Number(interval?.value || 60),
                        daily_sync_time: form.querySelector('[name="daily_sync_time"]')?.value || '',
                        selected_subject_ids: [...form.querySelectorAll('[name="selected_subject_ids"]:checked')].map((input) => Number(input.value))
                    };
                    await jsonRequest('/api/integrations/google-calendar/settings', 'PATCH', payload);
                    notify('Настройки Google Calendar сохранены.');
                    await renderGoogleCalendar();
                } catch (error) { notify(error.message || 'Не удалось сохранить настройки.', 'danger'); }
                finally { submit.disabled = false; }
            });
            area.querySelector('[data-google-sync]')?.addEventListener('click', async (event) => {
                const button = event.currentTarget; button.disabled = true;
                try {
                    const result = await formRequest('/api/integrations/google-calendar/sync');
                    notify(result.started ? 'Синхронизация выполнена.' : 'Синхронизация поставлена в очередь.');
                    await renderGoogleCalendar();
                } catch (error) { notify(error.message || 'Не удалось синхронизировать.', 'danger'); }
                finally { button.disabled = false; }
            });
            area.querySelector('[data-google-disconnect]')?.addEventListener('click', async () => {
                if (!window.confirm('Отключить Google Calendar? Созданный календарь и его события останутся в Google.')) return;
                try {
                    const result = await formRequest('/api/integrations/google-calendar/disconnect');
                    notify(result.revoke_failed ? 'Подключение удалено из Calendar; разрешение также можно отозвать в настройках Google.' : 'Google Calendar отключён.');
                    await renderGoogleCalendar();
                } catch (error) { notify(error.message || 'Не удалось отключить Google Calendar.', 'danger'); }
            });
        } catch (error) { area.innerHTML = `<div class="app-alert app-alert-danger">${escapeHtml(error.message || 'Не удалось загрузить Google Calendar.')}</div>`; }
    }

    async function renderNotifications() {
        const area = content();
        area.innerHTML = '<section class="app-surface app-list-surface"><div class="app-modal-loading"><span class="app-spinner" aria-hidden="true"></span><div>Загрузка уведомлений…</div></div></section>';
        try {
            const rows = await request('/api/notifications');
            area.innerHTML = `<section class="app-surface app-list-surface"><div class="app-list-head"><span>${rows.length} уведомлений</span>${rows.some((row) => !row.is_read) ? '<button class="app-btn app-btn-secondary" type="button" data-mark-notifications>Прочитать всё</button>' : ''}</div><div class="app-event-list">${rows.length ? rows.map((row) => `<button class="app-notification-row${row.is_read ? '' : ' is-unread'}" type="button" data-notification-id="${Number(row.id)}" data-notification-event="${Number(row.event_id || 0)}"><span><strong>${escapeHtml(row.message)}</strong><small>${formatDate(row.created_at)}</small></span><span>${row.is_read ? 'Прочитано' : 'Новое'}</span></button>`).join('') : emptyMarkup('Уведомлений нет', 'Новые сообщения появятся здесь.')}</div></section>`;
        } catch (error) { area.innerHTML = `<div class="app-alert app-alert-danger">${escapeHtml(error.message || 'Не удалось загрузить уведомления.')}</div>`; }
    }

    function localDateTime(value) {
        if (!value) return '';
        return schoolDateTime(value).slice(0, 16);
    }

    function readDraft() {
        try { return JSON.parse(sessionStorage.getItem(draftKey()) || '{}'); } catch { return {}; }
    }
    function saveDraft(form) {
        const payload = Object.fromEntries(new FormData(form).entries());
        payload.responsible_ids = checkedValues('#responsiblePicker input:checked').join(',');
        payload.target_audience_ids = checkedValues('#audiencePicker input:checked').join(',');
        try { sessionStorage.setItem(draftKey(), JSON.stringify(payload)); } catch { /* session storage is optional */ }
    }
    function clearDraft() { try { sessionStorage.removeItem(draftKey()); } catch { /* session storage is optional */ } }
    function checkedValues(selector) { return [...document.querySelectorAll(selector)].map((input) => input.value); }

    function entityPicker(id, label, values, selected = [], { multiple = true, subtitle = () => '' } = {}) {
        const selectedIds = new Set(selected.map(String));
        return `<section class="entity-picker" id="${id}"><span class="app-label">${label}</span><input class="app-input entity-picker-search" type="search" placeholder="Поиск" aria-label="Поиск: ${label}"><div class="entity-picker-list">${values.map((item) => `<label class="entity-picker-option"><input type="${multiple ? 'checkbox' : 'radio'}" name="${id}" value="${Number(item.id)}"${selectedIds.has(String(item.id)) ? ' checked' : ''}><span><strong>${escapeHtml(item.name)}</strong>${subtitle(item) ? `<small>${escapeHtml(subtitle(item))}</small>` : ''}</span></label>`).join('')}</div><div class="entity-picker-chips" aria-live="polite"></div></section>`;
    }

    function syncPicker(picker) {
        if (!picker) return;
        const search = picker.querySelector('.entity-picker-search');
        const update = () => {
            const term = search?.value.trim().toLocaleLowerCase('ru-RU') || '';
            picker.querySelectorAll('.entity-picker-option').forEach((option) => { option.hidden = term && !option.textContent.toLocaleLowerCase('ru-RU').includes(term); });
            const chips = picker.querySelector('.entity-picker-chips');
            const selected = [...picker.querySelectorAll('input:checked')].map((input) => input.closest('label')?.querySelector('strong')?.textContent).filter(Boolean);
            if (chips) chips.innerHTML = selected.map((name) => `<span>${escapeHtml(name)}</span>`).join('');
        };
        picker.addEventListener('input', update); picker.addEventListener('change', update); update();
    }

    function audienceOptions(type, selected = []) {
        const options = state.formOptions || {};
        if (type === 'all') return '<p class="app-help">Событие будет доступно всем пользователям системы.</p>';
        if (type === 'parallel') {
            const parallels = [...new Set((options.classes || []).map((item) => String(item.name || '').match(/^\d+/)?.[0]).filter(Boolean))].sort((a, b) => Number(a) - Number(b)).map((name) => ({ id: name, name: `${name} класс` }));
            return entityPicker('audiencePicker', 'Параллель *', parallels, selected, { multiple: false });
        }
        const mapping = { class: ['Класс *', options.classes, false], multiple_classes: ['Классы *', options.classes, true], department: ['Кафедра *', options.departments, false], specific_users: ['Пользователи *', options.users, true] };
        const [label, values, multiple] = mapping[type] || mapping.class;
        return entityPicker('audiencePicker', label, values || [], selected, { multiple, subtitle: (item) => item.kaf_name || item.role_name || '' });
    }

    function eventFormMarkup(source = {}, mode = 'create') {
        const draft = mode === 'create' ? readDraft() : {};
        const event = { ...draft, ...source };
        const options = state.formOptions || {};
        const types = options.types || [];
        const audienceType = event.target_audience_type || options.defaults?.target_audience_type || 'class';
        const audience = String(event.target_audience_ids || event.target_audience_id || '').split(',').filter(Boolean);
        const responsible = String(event.responsible_ids || options.defaults?.responsible_ids?.join(',') || '').split(',').filter(Boolean);
        const rewardsEnabled = mode === 'create' ? Boolean(event.enable_rewards) : Boolean(event.reward_type && event.reward_type !== 'none');
        const now = `${schoolToday()}T09:00`;
        const end = `${schoolToday()}T10:00`;
        return `<form class="event-form app-composer-form" id="workspaceEventForm" data-mode="${mode}" data-event-id="${Number(event.id || 0)}">
            <section class="app-form-section"><h3>Основное</h3><label class="app-field"><span class="app-label">Название *</span><input class="app-input" name="title" maxlength="100" required value="${escapeHtml(event.title || '')}" placeholder="Например, олимпиада по математике"></label><div class="app-two-col"><label class="app-field"><span class="app-label">Тип *</span><select class="app-select" name="event_type_id" required><option value="">Выберите тип</option>${types.map((type) => `<option value="${Number(type.id)}"${Number(type.id) === Number(event.event_type_id) ? ' selected' : ''}>${escapeHtml(type.name)}</option>`).join('')}</select></label><label class="app-field"><span class="app-label">Уровень</span><select class="app-select" name="level">${[['school', 'Школьный'], ['city', 'Городской'], ['regional', 'Региональный'], ['national', 'Всероссийский'], ['international', 'Международный']].map(([value, label]) => `<option value="${value}"${(event.level || 'school') === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label></div><div class="app-two-col"><label class="app-field"><span class="app-label">Начало *</span><input class="app-input" type="datetime-local" name="start_datetime" required value="${localDateTime(event.start_datetime) || localDateTime(now)}"></label><label class="app-field"><span class="app-label">Окончание *</span><input class="app-input" type="datetime-local" name="end_datetime" required value="${localDateTime(event.end_datetime) || localDateTime(end)}"></label></div></section>
            <section class="app-form-section"><h3>Для кого</h3><label class="app-field"><span class="app-label">Аудитория *</span><select class="app-select" name="target_audience_type" id="audienceType"><option value="class">Конкретный класс</option><option value="multiple_classes">Несколько классов</option><option value="parallel">Целая параллель</option><option value="department">Кафедра</option><option value="specific_users">Конкретные пользователи</option><option value="all">Все пользователи</option></select></label><div id="audienceValue">${audienceOptions(audienceType, audience)}</div></section>
            <section class="app-form-section"><h3>Ответственные *</h3>${entityPicker('responsiblePicker', 'Организаторы', (options.users || []).filter((person) => [2, 3, 4, 5].includes(Number(person.type))), responsible, { subtitle: (person) => person.role_name || 'сотрудник' })}</section>
            <details class="app-form-advanced"${event.description || event.location || event.is_registration_enabled ? ' open' : ''}><summary>Дополнительные параметры</summary><div class="app-stack app-section-gap"><label class="app-field"><span class="app-label">Описание</span><textarea class="app-textarea" name="description" rows="3" maxlength="500" placeholder="Коротко опишите событие">${escapeHtml(event.description || '')}</textarea></label><label class="app-field"><span class="app-label">Место проведения</span><input class="app-input" name="location" maxlength="255" value="${escapeHtml(event.location || '')}" placeholder="Актовый зал, кабинет 301"></label><div class="app-two-col"><label class="app-field"><span class="app-label">Предмет</span><select class="app-select" name="subject_id"><option value="">Не выбран</option>${(options.subjects || []).map((item) => `<option value="${Number(item.id)}"${Number(item.id) === Number(event.subject_id) ? ' selected' : ''}>${escapeHtml(item.name)}</option>`).join('')}</select></label><label class="app-field"><span class="app-label">Кафедра</span><select class="app-select" name="department_id"><option value="">Не выбрана</option>${(options.departments || []).map((item) => `<option value="${Number(item.id)}"${Number(item.id) === Number(event.department_id) ? ' selected' : ''}>${escapeHtml(item.name)}</option>`).join('')}</select></label></div><label class="app-check"><input type="checkbox" name="is_registration_enabled" value="1"${event.is_registration_enabled ? ' checked' : ''}><span>Открыть самостоятельную запись</span></label><label class="app-check"><input type="checkbox" name="enable_rewards" value="1"${rewardsEnabled ? ' checked' : ''}><span>Указать награды за участие</span></label><div class="app-two-col"><label class="app-field"><span class="app-label">Тип награды</span><select class="app-select" name="reward_type"><option value="educational">Учебная</option><option value="competitive">Соревновательная</option></select></label><label class="app-field"><span class="app-label">Призовых мест</span><input class="app-input" type="number" name="places_count" min="1" max="100" value="${escapeHtml(event.reward_places || 3)}"></label></div>${Number(state.bootstrap?.user?.type) === 5 ? `<label class="app-check"><input type="checkbox" name="is_admin_event" value="1"${event.is_admin_event ? ' checked' : ''}><span>Административное мероприятие</span></label>` : ''}</div></details>
            <footer class="app-form-actions"><button class="app-btn app-btn-primary" type="submit">${mode === 'edit' ? 'Сохранить и отправить' : mode === 'copy' ? 'Создать повтор' : 'Создать мероприятие'}</button><button class="app-btn app-btn-secondary" type="button" data-dialog-close>Отмена</button></footer></form>`;
    }

    function initializeComposer(event = {}) {
        document.getElementById('audienceType').value = event.target_audience_type || readDraft().target_audience_type || state.formOptions.defaults?.target_audience_type || 'class';
        const rewardType = document.querySelector('#workspaceEventForm [name="reward_type"]');
        const selectedReward = event.reward_type || readDraft().reward_type;
        if (rewardType && ['educational', 'competitive'].includes(selectedReward)) rewardType.value = selectedReward;
        [document.getElementById('responsiblePicker'), document.getElementById('audiencePicker')].forEach(syncPicker);
        document.getElementById('audienceType')?.addEventListener('change', (change) => {
            const selected = [];
            document.getElementById('audienceValue').innerHTML = audienceOptions(change.target.value, selected);
            syncPicker(document.getElementById('audiencePicker'));
        });
        document.getElementById('workspaceEventForm')?.addEventListener('input', (event) => saveDraft(event.currentTarget));
        document.getElementById('workspaceEventForm')?.addEventListener('change', (event) => saveDraft(event.currentTarget));
    }

    async function openComposer(mode = 'create', eventId = null, opener = document.activeElement) {
        if (!can('create_event')) return notify('У вас нет права создавать мероприятия.', 'danger');
        const body = document.getElementById('eventComposerBody');
        body.innerHTML = '<div class="app-modal-loading"><span class="app-spinner" aria-hidden="true"></span><div>Загрузка формы…</div></div>';
        openDialog('eventComposer', opener);
        try {
            const [options, source] = await Promise.all([state.formOptions ? Promise.resolve(state.formOptions) : request('/api/event-form-options'), eventId ? request(`/api/events/${encodeURIComponent(eventId)}`) : Promise.resolve({})]);
            state.formOptions = options;
            const event = mode === 'create' ? {} : source;
            document.getElementById('eventComposerLabel').textContent = mode === 'edit' ? 'Редактировать мероприятие' : mode === 'copy' ? 'Повторить мероприятие' : 'Создать мероприятие';
            document.getElementById('eventComposerKicker').textContent = mode === 'edit' ? 'Рабочая версия' : mode === 'copy' ? 'На основе существующего' : 'Новое событие';
            body.innerHTML = eventFormMarkup(event, mode);
            initializeComposer(event);
            document.getElementById('workspaceEventForm')?.addEventListener('submit', (submit) => submitEventForm(submit, mode, event.id));
            setURL({ compose: mode, event: eventId }, { replace: true });
        } catch (error) { body.innerHTML = `<div class="app-alert app-alert-danger">${escapeHtml(error.message || 'Не удалось загрузить форму.')}</div>`; }
    }

    async function submitEventForm(submit, mode, eventId) {
        submit.preventDefault();
        const form = submit.currentTarget;
        const data = Object.fromEntries(new FormData(form).entries());
        const audience = checkedValues('#audiencePicker input:checked');
        const responsible = checkedValues('#responsiblePicker input:checked');
        data.target_audience_ids = audience.join(',');
        data.target_audience_id = audience[0] || '';
        data.responsible_ids = responsible.join(',');
        if (data.target_audience_type === 'all') data.target_audience_id = '';
        if (!responsible.length) return notify('Выберите хотя бы одного ответственного.', 'danger');
        if (data.target_audience_type !== 'all' && !audience.length) return notify('Выберите аудиторию мероприятия.', 'danger');
        const button = form.querySelector('[type="submit"]'); button.disabled = true; button.textContent = 'Сохраняем…';
        try {
            const result = await formRequest(mode === 'edit' ? `/events/edit/${encodeURIComponent(eventId)}` : '/events/create', data);
            clearDraft(); closeDialog('eventComposer'); setURL({ compose: null, event: null }, { replace: true });
            await refreshBootstrap();
            navigate('mine', { replace: true });
            if (result.event) setTimeout(() => window.openEventModal?.(result.event), 100);
            notify(mode === 'edit' ? 'Изменения сохранены и отправлены на согласование.' : 'Мероприятие создано и отправлено на согласование.');
        } catch (error) { notify(error.message || 'Не удалось сохранить мероприятие.', 'danger'); button.disabled = false; button.textContent = mode === 'edit' ? 'Сохранить и отправить' : 'Создать мероприятие'; }
    }

    async function runCommand(button) {
        const command = button.dataset.workspaceCommand;
        const eventId = Number(button.dataset.eventId);
        if (!eventId) return;
        if (command === 'edit' || command === 'copy') { closeDialog('eventModal'); return openComposer(command, eventId, button); }
        if (command === 'reject' || command === 'cancel' || command === 'delete') return window.openReasonModal?.(eventId, command, button.dataset.approvalId);
        if (command === 'review') { const event = await request(`/api/events/${eventId}`); return window.openReviewModal?.(eventId, event.review_text || ''); }
        if (command === 'approve') {
            if (button.disabled) return;
            button.disabled = true;
            try {
                await formRequest(`/events/admin-approve/${eventId}`, { approval_id: button.dataset.approvalId });
                closeDialog('eventModal');
                notify('Мероприятие опубликовано.');
                await refreshBootstrap();
                await renderCurrent();
            } catch (error) { notify(error.message, 'danger'); }
            finally { button.disabled = false; }
            return;
        }
        if (command === 'resend') {
            try { await formRequest(`/events/resend/${eventId}`); closeDialog('eventModal'); await refreshBootstrap(); navigate('mine', { replace: true }); notify('Мероприятие снова отправлено на согласование.'); } catch (error) { notify(error.message, 'danger'); }
            return;
        }
        if (command === 'complete') {
            if (!window.confirm('Подтвердить завершение мероприятия?')) return;
            try { await formRequest(`/api/events/${eventId}/complete`); closeDialog('eventModal'); await refreshBootstrap(); navigate('history', { replace: true }); notify('Мероприятие перенесено в историю.'); } catch (error) { notify(error.message, 'danger'); }
            return;
        }
        if (command === 'register' || command === 'unregister') {
            const childId = Number(button.dataset.childId || document.getElementById('registrationChild')?.value || 0);
            try { await formRequest(`/api/events/${eventId}/${command === 'register' ? 'register' : 'unregister'}`, childId ? { child_id: childId } : {}); window.openEventModal?.(eventId, button); state.calendar?.refetchEvents(); notify(command === 'register' ? 'Запись сохранена.' : 'Запись отменена.'); } catch (error) { notify(error.message || 'Не удалось изменить запись.', 'danger'); }
        }
    }

    async function refreshBootstrap() {
        const child = new URL(window.location.href).searchParams.get('child_id');
        state.bootstrap = await request(child === null ? '/api/workspace' : `/api/workspace?child_id=${encodeURIComponent(child)}`);
        window.workspaceBootstrap = state.bootstrap;
        return state.bootstrap;
    }

    async function renderCurrent() {
        const area = content();
        if (!area) return;
        state.calendar?.destroy(); state.calendar = null; window.calendar = null;
        area.setAttribute('aria-busy', 'true');
        renderHeader(); renderOverview(); updateNavigation();
        if (state.view === 'calendar') await renderCalendar();
        else if (state.view === 'moderation') await renderModeration();
        else if (['mine', 'children', 'history', 'reviews'].includes(state.view)) await renderList();
        else if (state.view === 'notifications') await renderNotifications();
        else if (state.view === 'analytics') { area.innerHTML = analyticsMarkup(); area.querySelectorAll('select').forEach((select) => select.addEventListener('change', loadAnalytics)); await loadAnalytics(); }
        else if (state.view === 'settings') { area.innerHTML = '<div class="app-modal-loading"><span class="app-spinner" aria-hidden="true"></span><div>Загрузка справочников…</div></div>'; try { area.innerHTML = settingsMarkup(await request('/api/workspace/settings')); } catch (error) { area.innerHTML = `<div class="app-alert app-alert-danger">${escapeHtml(error.message)}</div>`; } }
        else if (state.view === 'google-calendar') await renderGoogleCalendar();
        else if (state.view === 'import') { area.innerHTML = importMarkup(); initImport(); }
        area.setAttribute('aria-busy', 'false');
    }

    async function navigate(view, { replace = false } = {}) {
        if (state.bootstrap?.selected_child) {
            window.location.assign(`/?view=${encodeURIComponent(view)}`);
            return;
        }
        const allowed = state.bootstrap?.navigation?.some((item) => item.view === view) || view === 'calendar';
        const destination = allowed && VIEWS[view] ? view : 'calendar';
        if (state.view !== destination) {
            clearTimeout(state.searchTimer);
            Object.assign(state.filters, DEFAULT_FILTERS);
            state.filtersExpanded = false;
            state.calendarDate = '';
            state.audience = 'all';
        }
        state.page = 1;
        state.view = destination;
        setURL({ view: state.view, event: null, compose: null, date: state.calendarDate, audience: state.audience, ...state.filters }, { replace });
        await renderCurrent();
    }

    async function routeFromLocation({ replace = true } = {}) {
        const next = urlState();
        state.view = next.view;
        state.audience = next.view === 'calendar' || state.bootstrap?.selected_child ? next.audience : 'all';
        state.filters = next.filters;
        state.calendarDate = next.date;
        state.page = 1;
        if (replace) setURL({ view: state.view, audience: state.audience, ...state.filters }, { replace: true });
        await renderCurrent();
        if (next.compose && !state.bootstrap?.selected_child) openComposer(next.compose, next.event || null);
        else if (next.event) window.openEventModal?.(next.event);
    }

    function refreshFilteredEvents() {
        state.page = 1;
        if (state.calendar) {
            state.calendar.refetchEvents();
            return renderUpcomingEvents();
        }
        return renderEventResults();
    }

    function attachEvents() {
        document.addEventListener('click', async (event) => {
            const navigation = event.target.closest('[data-workspace-view]');
            if (navigation && navigation.tagName === 'A') {
                event.preventDefault();
                if (navigation.closest('#sidebar')) closeDialog('sidebar');
                await navigate(navigation.dataset.workspaceView);
                return;
            }
            const compose = event.target.closest('[data-compose]'); if (compose) return openComposer(compose.dataset.compose, null, compose);
            const audienceButton = event.target.closest('[data-audience]');
            if (audienceButton) {
                const audience = audienceButton.dataset.audience === 'mine' ? 'mine' : 'all';
                const switchToCalendar = state.view !== 'calendar' && !state.bootstrap?.selected_child;
                if (state.audience === audience && !switchToCalendar) return;
                state.audience = audience;
                if (switchToCalendar) state.view = 'calendar';
                setURL({ view: state.view, audience, search: state.filters.search });
                if (switchToCalendar) {
                    await renderCurrent();
                    content().querySelector(`[data-audience="${audience}"]`)?.focus();
                    return;
                }
                content().querySelectorAll('[data-audience]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.audience === audience)));
                renderOverview();
                const queue = document.getElementById('calendarApprovalQueue');
                if (queue) { queue.hidden = true; if (audience === 'all') renderCalendarApprovalQueue(); }
                await refreshFilteredEvents();
                return;
            }
            const calendarDate = event.target.closest('[data-calendar-date]');
            if (calendarDate) {
                state.calendar?.gotoDate(calendarDate.dataset.calendarDate);
                document.querySelector('.app-calendar-panel')?.focus();
                return;
            }
            if (event.target.closest('[data-calendar-retry]')) return refreshFilteredEvents();
            const open = event.target.closest('[data-open-event]');
            if (open) { const eventId = Number(open.dataset.openEvent); if (state.view === 'moderation' && open.closest('#moderationQueue')) selectModeration(eventId, open); else window.openEventModal?.(eventId, open); return; }
            const command = event.target.closest('[data-workspace-command]'); if (command) { event.preventDefault(); runCommand(command); return; }
            if (event.target.closest('[data-close-moderation]')) { closeModeration({ restoreFocus: true }); return; }
            const page = event.target.closest('[data-list-page]');
            if (page) { state.page = Number(page.dataset.listPage); await renderEventResults({ focusResults: true }); return; }
            const filterToggle = event.target.closest('[data-toggle-filters]');
            if (filterToggle) {
                state.filtersExpanded = !state.filtersExpanded;
                filterToggle.setAttribute('aria-expanded', String(state.filtersExpanded));
                return;
            }
            if (event.target.closest('[data-reset-filters]')) {
                clearTimeout(state.searchTimer);
                Object.assign(state.filters, DEFAULT_FILTERS);
                const search = document.querySelector('[data-filter="search"]');
                if (search) search.value = '';
                selectFilters(content());
                content().querySelector('[data-toggle-filters]').textContent = filterButtonLabel();
                setURL(state.filters, { replace: true });
                await refreshFilteredEvents();
                return;
            }
            if (event.target.closest('[data-mark-notifications]')) { await formRequest('/api/notifications/mark-all-read'); await refreshBootstrap(); await renderCurrent(); return; }
            const notification = event.target.closest('[data-notification-id]');
            if (notification) {
                const eventId = Number(notification.dataset.notificationEvent);
                try {
                    await formRequest(`/api/notifications/${notification.dataset.notificationId}/read`);
                    await refreshBootstrap();
                    updateNavigation();
                    renderHeader();
                    notification.classList.remove('is-unread');
                    notification.lastElementChild.textContent = 'Прочитано';
                    if (eventId) window.openEventModal?.(eventId, notification);
                    else await renderCurrent();
                } catch (error) { notify(error.message, 'danger'); }
            }
        });
        document.addEventListener('input', (event) => {
            const field = event.target.closest('[data-filter]');
            if (!field || field.dataset.filter !== 'search') return;
            state.filters.search = field.value;
            clearTimeout(state.searchTimer);
            state.searchTimer = setTimeout(() => {
                setURL({ search: state.filters.search }, { replace: true });
                if (field.isConnected) refreshFilteredEvents();
            }, 250);
        });
        document.addEventListener('change', (event) => {
            const field = event.target.closest('[data-filter]');
            if (!field || field.dataset.filter === 'search') return;
            state.filters[field.dataset.filter] = field.value;
            content().querySelector('[data-toggle-filters]').textContent = filterButtonLabel();
            setURL({ [field.dataset.filter]: field.value }, { replace: true });
            refreshFilteredEvents();
        });
        window.addEventListener('popstate', () => routeFromLocation({ replace: false }));
        dialog('eventComposer')?.addEventListener('close', () => setURL({ compose: null, event: null }, { replace: true }));
    }

    document.addEventListener('DOMContentLoaded', async () => {
        try { await refreshBootstrap(); await routeFromLocation(); attachEvents(); }
        catch (error) { const area = content(); if (area) area.innerHTML = `<div class="app-alert app-alert-danger">${escapeHtml(error.message || 'Не удалось загрузить рабочее пространство.')}</div>`; }
    });

    window.workspace = { state, notify, openComposer, runCommand, refreshBootstrap, navigate, renderCurrent };
    window.openEventComposer = openComposer;
})();
