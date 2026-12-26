(() => {
    const STATUS = {
        WAITING_ADMIN: { text: 'На модерации', className: 'waiting', color: '#f79009' },
        APPROVED: { text: 'Опубликовано', className: 'approved', color: '#12b76a' },
        REJECTED: { text: 'Отклонено', className: 'rejected', color: '#d92d20' },
        CANCELED: { text: 'Отменено', className: 'canceled', color: '#d92d20' },
        COMPLETED: { text: 'Завершено', className: 'completed', color: '#155eef' },
        DRAFT: { text: 'Черновик', className: 'draft', color: '#98a2b3' }
    };
    const audienceLabels = { all: 'Все пользователи', class: 'Класс', parallel: 'Параллель', department: 'Кафедра', specific_users: 'Выбранные пользователи', multiple_classes: 'Несколько классов' };
    const levelLabels = { school: 'Школьный', city: 'Городской', regional: 'Региональный', national: 'Всероссийский', international: 'Международный' };
    const workspaceUserId = () => Number(window.workspaceBootstrap?.user?.id ?? document.querySelector('meta[name="user-id"]')?.content);
    const workspaceRole = () => Number(window.workspaceBootstrap?.user?.type ?? document.querySelector('meta[name="user-role"]')?.content);
    const schoolTimeZone = 'Europe/Moscow';
    const schoolDateFormatter = new Intl.DateTimeFormat('sv-SE', {
        timeZone: schoolTimeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>'"]/g, (symbol) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[symbol]));
    }

    function formatDate(value) {
        if (!value) return 'Не указано';
        const wallTime = schoolDateTime(value);
        if (!wallTime) return 'Не указано';
        const date = new Date(`${wallTime}+03:00`);
        return Number.isNaN(date.valueOf()) ? 'Не указано' : date.toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short', timeZone: schoolTimeZone });
    }

    function schoolDateTime(value) {
        const wallTime = typeof value === 'string' ? value.replace(' ', 'T') : '';
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(wallTime)) return wallTime;
        if (!value) return '';
        const date = new Date(value);
        if (Number.isNaN(date.valueOf())) return '';
        const parts = Object.fromEntries(schoolDateFormatter.formatToParts(date).map(({ type, value }) => [type, value]));
        return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
    }

    function commandButton(command, eventId, label, className = 'app-btn app-btn-secondary', extra = '') {
        return `<button type="button" class="${className}" data-workspace-command="${command}" data-event-id="${Number(eventId)}" ${extra}>${label}</button>`;
    }

    async function fetchJSON(url, options) {
        const response = await fetch(url, options);
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Не удалось получить данные');
        return data;
    }

    window.loadStats = async function loadStats() {
        try {
            const data = await fetchJSON('/api/workspace');
            window.workspaceBootstrap = data;
            const values = {
                totalEvents: data.counts.all,
                approvedEvents: data.counts.approved,
                pendingEvents: data.counts.pending,
                archiveEvents: data.counts.archive
            };
            Object.entries(values).forEach(([id, value]) => {
                const element = document.getElementById(id);
                if (element) element.textContent = value || 0;
            });
            const badge = document.getElementById('pendingBadge');
            if (badge) { badge.textContent = data.counts.pending || 0; badge.hidden = !data.counts.pending; }
            return data;
        } catch (error) {
            console.error('Не удалось загрузить сводку:', error);
            return null;
        }
    };

    function registrationMarkup(eventId) {
        const role = workspaceRole();
        const selectedChild = window.workspaceBootstrap?.selected_child;
        if (selectedChild) return `<section class="app-detail-panel" id="registrationPanel" hidden><h3>Запись ребёнка</h3><p>${escapeHtml(selectedChild.name)}</p><div class="app-actions-row" id="registrationAction"></div></section>`;
        if (![1, 6].includes(role)) return '';
        if (role === 6) {
            const children = window.workspaceBootstrap?.children || [];
            const choices = children.map((child) => `<option value="${Number(child.id)}">${escapeHtml(child.name)}${child.class_name ? ` · ${escapeHtml(child.class_name)}` : ''}</option>`).join('');
            return `<section class="app-detail-panel" id="registrationPanel" hidden><h3>Запись ребёнка</h3>${choices ? `<label class="app-field"><span class="app-label">Участник</span><select class="app-select" id="registrationChild">${choices}</select></label><div class="app-actions-row" id="registrationAction"></div>` : ''}</section>`;
        }
        return '<section class="app-detail-panel" id="registrationPanel" hidden><h3>Участие</h3><div class="app-actions-row" id="registrationAction"></div></section>';
    }

    function renderRegistrationAction(event) {
        const container = document.getElementById('registrationAction');
        if (!container) return;
        const panel = document.getElementById('registrationPanel');
        const badge = document.getElementById('registrationOpenBadge');
        const role = workspaceRole();
        const selectedChild = document.getElementById('registrationChild');
        let revision = 0;
        let availableForAnotherChild = false;
        const check = (childId) => fetchJSON(`/api/events/${encodeURIComponent(event.id)}/is-registered${childId ? `?child_id=${encodeURIComponent(childId)}` : ''}`);
        const update = async () => {
            const currentRevision = ++revision;
            const childId = Number(window.workspaceBootstrap?.selected_child?.id || (role === 6 ? selectedChild?.value : 0) || 0);
            if ((role === 6 || window.workspaceBootstrap?.selected_child) && !childId) return;
            container.innerHTML = '<span class="app-help">Проверяем запись…</span>';
            try {
                const result = await check(childId);
                if (currentRevision !== revision || !container.isConnected) return;
                panel.hidden = !(result.registered || result.can_register || availableForAnotherChild);
                if (badge) badge.hidden = !result.can_register;
                const childAttribute = childId ? `data-child-id="${childId}"` : '';
                container.innerHTML = result.registered
                    ? (result.can_unregister ? commandButton('unregister', event.id, 'Отменить запись', 'app-btn app-btn-danger', childAttribute) : '<span class="app-help">Запись нельзя отменить.</span>')
                    : (result.can_register ? commandButton('register', event.id, childId ? 'Записать ребёнка' : 'Записаться', 'app-btn app-btn-primary', childAttribute) : '<span class="app-help">Запись недоступна для этого участника.</span>');
            } catch (error) {
                if (currentRevision !== revision || !container.isConnected) return;
                panel.hidden = false;
                if (badge) badge.hidden = true;
                container.textContent = error.message || 'Не удалось проверить запись.';
            }
        };
        selectedChild?.addEventListener('change', update);
        if (selectedChild && selectedChild.options.length > 1) {
            const currentRevision = ++revision;
            Promise.allSettled([...selectedChild.options].map((option) => check(Number(option.value))))
                .then((results) => {
                    if (currentRevision !== revision || !container.isConnected) return;
                    const eligible = results.findIndex((result) => result.status === 'fulfilled' && (result.value.registered || result.value.can_register));
                    availableForAnotherChild = eligible !== -1;
                    if (eligible !== -1) selectedChild.selectedIndex = eligible;
                    else if (results.every((result) => result.status === 'fulfilled')) return;
                    update();
                });
        } else update();
    }

    async function loadParticipants(eventId) {
        const list = document.getElementById('participantsList');
        const count = document.getElementById('participantsCount');
        try {
            const participants = await fetchJSON(`/api/events/${encodeURIComponent(eventId)}/participants`);
            if (count) count.textContent = participants.length;
            if (list) list.innerHTML = participants.length ? participants.map((participant) => `<div>${escapeHtml(participant.user_name)}${participant.class_name ? ` · ${escapeHtml(participant.class_name)}` : ''}</div>`).join('') : '<span class="app-help">Пока нет участников</span>';
        } catch { if (list) list.innerHTML = '<span class="app-help">Не удалось загрузить список</span>'; }
    }

    async function loadApprovals(eventId, eventStatus) {
        const list = document.getElementById('approvalsList');
        const heading = document.getElementById('approvalsHeading');
        try {
            const approvals = await fetchJSON(`/api/events/${encodeURIComponent(eventId)}/approvals`);
            if (heading) heading.textContent = eventStatus === 'WAITING_ADMIN' ? 'Ожидается решение администратора' : 'Решение по согласованию';
            if (list) list.innerHTML = approvals.length ? approvals.map((approval) => `<div><strong>${escapeHtml(approval.user_name)}</strong><br><span class="app-help">${approval.status === 'approved' ? 'Подтверждено' : approval.status === 'rejected' ? 'Отклонено' : approval.status === 'not_required' ? 'Решение не требовалось' : eventStatus === 'WAITING_ADMIN' ? 'Ожидает решения' : 'Без решения'}${approval.comment ? ` · ${escapeHtml(approval.comment)}` : ''}</span></div>`).join('') : '<span class="app-help">Нет данных по согласованию</span>';
        } catch { if (list) list.innerHTML = '<span class="app-help">Не удалось загрузить данные</span>'; }
    }

    function eventActions(event, isOwner, isAdmin) {
        const actions = [];
        const canManage = Boolean(window.workspaceBootstrap?.user?.permissions?.create_event) && (isAdmin || isOwner);
        const canEdit = canManage && ['WAITING_ADMIN', 'REJECTED'].includes(event.status);
        if (canEdit) actions.push(commandButton('edit', event.id, 'Редактировать', 'app-btn app-btn-primary'));
        if (canManage && isOwner && event.status === 'REJECTED') actions.push(commandButton('copy', event.id, 'Повторить', 'app-btn app-btn-warning'));
        if (canManage && isOwner && event.status === 'REJECTED') actions.push(commandButton('resend', event.id, 'Отправить повторно', 'app-btn app-btn-secondary'));
        if (canManage && event.status === 'APPROVED') actions.push(commandButton('complete', event.id, 'Завершить', 'app-btn app-btn-primary'));
        if (canManage && isOwner && ['WAITING_ADMIN', 'REJECTED'].includes(event.status)) actions.push(commandButton('delete', event.id, 'Удалить', 'app-btn app-btn-danger'));
        if (event.can_approve_assigned && event.status === 'WAITING_ADMIN') actions.push(commandButton('approve', event.id, 'Подтвердить', 'app-btn app-btn-primary', `data-approval-id="${Number(event.assigned_approval_id)}"`));
        if (event.can_approve_assigned && event.status === 'WAITING_ADMIN') actions.push(commandButton('reject', event.id, 'Отклонить', 'app-btn app-btn-danger', `data-approval-id="${Number(event.assigned_approval_id)}"`));
        if (isAdmin && ['APPROVED', 'WAITING_ADMIN'].includes(event.status)) actions.push(commandButton('cancel', event.id, 'Отменить', 'app-btn app-btn-danger'));
        if (event.can_review && event.status === 'COMPLETED') actions.push(commandButton('review', event.id, event.review_text ? 'Изменить отзыв' : 'Добавить отзыв', 'app-btn app-btn-secondary'));
        return actions.join('');
    }

    window.calendarUI = {
        status: STATUS,
        escapeHtml,
        formatDate,
        schoolDateTime,
        renderEvent(event) {
            const body = document.getElementById('eventModalBody');
            const footer = document.getElementById('eventModalFooter');
            const title = document.getElementById('eventModalLabel');
            if (!body || !footer || !title) return;
            const status = STATUS[event.status] || STATUS.DRAFT;
            const userId = workspaceUserId();
            const role = workspaceRole();
            const familyView = Boolean(window.workspaceBootstrap?.selected_child);
            const isOwner = !familyView && Number(event.created_by) === userId;
            const isAdmin = !familyView && role === 5;
            const canCheckRegistration = event.status === 'APPROVED' && (familyView || [1, 6].includes(role));
            title.textContent = event.title || 'Мероприятие';
            body.innerHTML = `
                <div class="app-detail-layout">
                    <section>
                        <div class="app-detail-statuses"><span class="app-status app-status-${status.className}">${status.text}</span><span class="app-type">${escapeHtml(event.type_name || 'Без типа')}</span>${event.is_admin_event ? '<span class="app-type">Административное</span>' : ''}<span class="app-type" id="registrationOpenBadge" hidden>Запись открыта</span></div>
                        <dl class="app-detail-list">
                            <div><dt>Дата и время</dt><dd>${formatDate(event.start_datetime)} — ${formatDate(event.end_datetime)}</dd></div>
                            ${event.location ? `<div><dt>Место</dt><dd>${escapeHtml(event.location)}</dd></div>` : ''}
                            ${event.description ? `<div><dt>Описание</dt><dd>${escapeHtml(event.description)}</dd></div>` : ''}
                            <div><dt>Уровень</dt><dd>${levelLabels[event.level] || 'Не указан'}</dd></div>
                            <div><dt>Организатор</dt><dd>${escapeHtml(event.creator_name || 'Неизвестен')}</dd></div>
                            ${event.responsible_names?.length ? `<div><dt>Ответственные</dt><dd>${escapeHtml(event.responsible_names.join(', '))}</dd></div>` : ''}
                            <div><dt>Аудитория</dt><dd>${escapeHtml(event.audience_name || audienceLabels[event.target_audience_type] || 'Не указана')}</dd></div>
                        </dl>
                        ${event.rejection_reason ? `<p class="app-alert app-alert-danger">Причина отклонения: ${escapeHtml(event.rejection_reason)}</p>` : ''}
                        ${event.cancel_reason ? `<p class="app-alert app-alert-warning">Причина отмены: ${escapeHtml(event.cancel_reason)}</p>` : ''}
                        ${event.review_text ? `<section class="app-detail-panel app-section-gap"><h3>Отзыв</h3><p>${escapeHtml(event.review_text)}</p></section>` : ''}
                    </section>
                    <aside class="app-detail-aside">
                        <section class="app-detail-panel"><h3>Статус</h3><span class="app-status app-status-${status.className}">${status.text}</span>${event.status === 'WAITING_ADMIN' ? '<p>Для публикации достаточно подтверждения одного администратора. Первое решение окончательно.</p>' : ''}</section>
                        ${isOwner || isAdmin ? '<section class="app-detail-panel"><h3>Участники <span id="participantsCount">0</span></h3><div id="participantsList" class="app-detail-rows"><span class="app-help">Загрузка…</span></div></section>' : ''}
                        ${isOwner || isAdmin ? '<section class="app-detail-panel"><h3 id="approvalsHeading">Согласование</h3><div id="approvalsList" class="app-detail-rows"><span class="app-help">Загрузка…</span></div></section>' : ''}
                        ${canCheckRegistration ? registrationMarkup(event.id) : ''}
                    </aside>
                </div>`;
            if (isOwner || isAdmin) loadParticipants(event.id);
            if (isOwner || isAdmin) loadApprovals(event.id, event.status);
            if (canCheckRegistration) renderRegistrationAction(event);
            footer.innerHTML = `<span></span><div class="app-actions-row">${eventActions(event, isOwner, isAdmin)}<button type="button" class="app-btn app-btn-secondary" data-dialog-close>Закрыть</button></div>`;
        }
    };

    function mountCalendar(calendarElement, options = {}) {
        if (!calendarElement || !window.FullCalendar) return null;
        window.currentUserId = document.querySelector('meta[name="user-id"]')?.content || 0;
        window.currentUserRole = document.querySelector('meta[name="user-role"]')?.content || 0;
        const compactCalendar = window.matchMedia('(max-width: 820px)');
        const compactToolbar = { left: 'title', center: 'prev,next today', right: 'listWeek,dayGridMonth' };
        const wideToolbar = { left: 'prev,next today', center: 'title', right: 'dayGridMonth,timeGridWeek,listWeek' };
        let isCompact = compactCalendar.matches;
        const calendar = new FullCalendar.Calendar(calendarElement, {
            initialView: isCompact ? 'listWeek' : 'dayGridMonth',
            initialDate: options.initialDate || schoolDateTime(new Date()).slice(0, 10),
            // FullCalendar's UTC view keeps the school's wall time stable across device time zones.
            timeZone: 'UTC',
            now: () => schoolDateTime(new Date()),
            locale: { code: 'ru', week: { dow: 1, doy: 4 }, allDayText: 'Весь день', moreLinkText: 'ещё', noEventsText: 'На эти даты нет мероприятий' },
            height: 'auto',
            headerToolbar: isCompact ? compactToolbar : wideToolbar,
            dayMaxEvents: isCompact ? 2 : false,
            buttonText: { prev: 'Назад', next: 'Вперёд', today: 'Сегодня', month: 'Месяц', week: 'Неделя', list: 'Список' },
            eventTimeFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
            async events(fetchInfo) {
                const inclusiveEnd = new Date(fetchInfo.end.getTime() - 1).toISOString().slice(0, 10);
                const params = new URLSearchParams({
                    view: options.view || 'calendar',
                    search: options.filters?.search || '',
                    status: options.filters?.status || 'all',
                    type: options.filters?.type || 'all',
                    from: fetchInfo.startStr.slice(0, 10),
                    to: inclusiveEnd,
                    range: 'overlap',
                    page_size: '100'
                });
                if (options.getAudience?.() === 'mine') params.set('audience', 'mine');
                const first = await fetchJSON(`/api/workspace/events?${params}`);
                const items = first.items || first;
                const pages = Math.ceil(first.total / first.page_size);
                for (let page = 2; page <= pages; page++) {
                    params.set('page', String(page));
                    const next = await fetchJSON(`/api/workspace/events?${params}`);
                    items.push(...next.items);
                }
                return items.map((item) => ({
                    id: item.id,
                    title: options.view === 'children' && item.child_name ? `${item.title} · ${item.child_name}` : item.title,
                    start: schoolDateTime(item.start_datetime),
                    end: schoolDateTime(item.end_datetime),
                    extendedProps: { status: item.status }
                }));
            },
            datesSet() { options.onDateChange?.(calendar.getDate().toISOString().slice(0, 10)); },
            eventSourceSuccess(items) { options.onFetchState?.(true); return items; },
            eventSourceFailure() { options.onFetchState?.(false); },
            eventClick(info) {
                info.jsEvent.preventDefault();
                window.openEventModal(info.event.id, info.jsEvent.target.closest('a') || info.el);
            },
            eventDidMount(info) {
                info.el.style.setProperty('--event-status-color', (STATUS[info.event.extendedProps.status] || STATUS.DRAFT).color);
                if (info.view.type === 'listWeek') {
                    const link = info.el.querySelector('.fc-list-event-title a');
                    if (link) {
                        const url = new URL(window.location.href);
                        url.searchParams.set('event', info.event.id);
                        link.href = `${url.pathname}${url.search}`;
                    }
                }
            },
            windowResize() {
                if (compactCalendar.matches === isCompact) return;
                isCompact = compactCalendar.matches;
                calendar.batchRendering(() => {
                    calendar.setOption('headerToolbar', isCompact ? compactToolbar : wideToolbar);
                    calendar.setOption('dayMaxEvents', isCompact ? 2 : false);
                    if (isCompact && calendar.view.type === 'timeGridWeek') calendar.changeView('listWeek');
                });
            }
        });
        calendar.render();
        window.calendar = calendar;
        return calendar;
    }
    window.calendarUI.mountCalendar = mountCalendar;
})();
