(() => {
    function dialogById(id) { return document.getElementById(id); }
    function openDialog(id, opener = document.activeElement) {
        const dialog = dialogById(id);
        if (!dialog || typeof dialog.showModal !== 'function') return;
        if (!dialog.open) {
            dialog._appOpener = opener instanceof HTMLElement ? opener : null;
            dialog.showModal();
            const focusTarget = dialog.querySelector('[autofocus], input:not([type="hidden"]), textarea, button');
            setTimeout(() => focusTarget?.focus(), 0);
        }
    }
    function closeDialog(id) { if (dialogById(id)?.open) dialogById(id).close(); }
    function closeAllPopovers(exceptId = null) {
        document.querySelectorAll('.app-popover.is-open').forEach((popover) => { if (popover.id !== exceptId) popover.classList.remove('is-open'); });
        document.querySelectorAll('[data-popover-trigger][aria-expanded="true"]').forEach((button) => {
            if (button.dataset.popoverTrigger !== exceptId) button.setAttribute('aria-expanded', 'false');
        });
    }
    async function request(url, options = {}) {
        const response = await fetch(url, { ...options, headers: { Accept: 'application/json', ...(options.headers || {}) } });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.success === false) throw new Error(data.error || 'Не удалось выполнить действие');
        return data;
    }
    function notify(message, tone = 'success') { window.workspace?.notify?.(message, tone); }
    function refreshAfterAction(message) {
        closeDialog('reasonModal'); closeDialog('eventModal');
        window.calendar?.refetchEvents();
        window.workspace?.refreshBootstrap?.().then(() => window.workspace?.renderCurrent?.());
        notify(message);
    }

    window.appUI = { openDialog, closeDialog, request, notify };

    document.addEventListener('DOMContentLoaded', () => {
        const drawer = document.getElementById('sidebar');
        const moreButton = document.querySelector('.app-mobile-nav [data-drawer-open="sidebar"]');
        const mobileViews = new Set(Array.from(document.querySelectorAll('.app-mobile-nav [data-workspace-view]'), (link) => link.dataset.workspaceView));
        drawer?.querySelectorAll('[data-workspace-view]').forEach((link) => {
            link.classList.toggle('app-drawer-primary-link', mobileViews.has(link.dataset.workspaceView));
        });
        const updateMoreState = () => {
            const active = drawer?.querySelector('[data-workspace-view][aria-current="page"]');
            moreButton?.classList.toggle('is-active', Boolean(active && !mobileViews.has(active.dataset.workspaceView)));
        };
        if (drawer) {
            new MutationObserver(updateMoreState).observe(drawer, { subtree: true, attributes: true, attributeFilter: ['aria-current'] });
            drawer.addEventListener('close', () => document.querySelectorAll('[data-drawer-open="sidebar"]').forEach((button) => button.setAttribute('aria-expanded', 'false')));
        }
        updateMoreState();
        document.addEventListener('click', (event) => {
            const closeButton = event.target.closest('[data-dialog-close]');
            if (closeButton) { closeButton.closest('dialog')?.close(); return; }
            const drawerButton = event.target.closest('[data-drawer-open]');
            if (drawerButton) { openDialog(drawerButton.dataset.drawerOpen, drawerButton); if (dialogById(drawerButton.dataset.drawerOpen)?.open) drawerButton.setAttribute('aria-expanded', 'true'); return; }
            if (event.target.closest('[data-drawer-close]')) { event.target.closest('dialog')?.close(); return; }
            const popoverButton = event.target.closest('[data-popover-trigger]');
            if (popoverButton) {
                const id = popoverButton.dataset.popoverTrigger;
                const popover = dialogById(id);
                const shouldOpen = !popover?.classList.contains('is-open');
                closeAllPopovers();
                if (popover && shouldOpen) { popover.classList.add('is-open'); popoverButton.setAttribute('aria-expanded', 'true'); }
                return;
            }
            if (!event.target.closest('.app-popover-root')) closeAllPopovers();
            const eventCard = event.target.closest('[data-event-id]');
            if (eventCard && !event.target.closest('a, button, form, input, select, textarea')) window.openEventModal(eventCard.dataset.eventId, eventCard);
        });
        document.querySelectorAll('dialog').forEach((dialog) => {
            dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
            dialog.addEventListener('cancel', (event) => { event.preventDefault(); dialog.close(); });
            dialog.addEventListener('close', () => { const opener = dialog._appOpener; dialog._appOpener = null; if (opener?.isConnected) setTimeout(() => opener.focus(), 0); });
        });
        document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeAllPopovers(); });
        document.getElementById('submitReasonBtn')?.addEventListener('click', () => {
            const eventId = document.getElementById('reasonEventId').value;
            const action = document.getElementById('reasonAction').value;
            submitReason(eventId, action, document.getElementById('reasonText').value.trim());
        });
        document.getElementById('submitReviewBtn')?.addEventListener('click', () => submitReview());
    });

    let eventModalRevision = 0;
    window.openEventModal = function openEventModal(eventId, opener) {
        const revision = ++eventModalRevision;
        const modalBody = document.getElementById('eventModalBody');
        const modalFooter = document.getElementById('eventModalFooter');
        const modalTitle = document.getElementById('eventModalLabel');
        if (modalFooter) modalFooter.replaceChildren();
        if (modalTitle) modalTitle.textContent = 'Мероприятие';
        if (modalBody) modalBody.innerHTML = '<div class="app-modal-loading"><span class="app-spinner" aria-hidden="true"></span><div>Загрузка информации…</div></div>';
        openDialog('eventModal', opener);
        const child = window.workspaceBootstrap?.selected_child;
        request(`/api/events/${encodeURIComponent(eventId)}${child ? `?child_id=${child.id}` : ''}`)
            .then((eventData) => {
                if (revision !== eventModalRevision || !dialogById('eventModal')?.open) return;
                if (!window.calendarUI) throw new Error('Модуль календаря недоступен');
                window.calendarUI.renderEvent(eventData);
            })
            .catch((error) => {
                if (revision !== eventModalRevision || !dialogById('eventModal')?.open || !modalBody) return;
                modalBody.replaceChildren();
                const alert = document.createElement('div');
                alert.className = 'app-alert app-alert-danger';
                alert.textContent = error.message || 'Не удалось загрузить информацию.';
                modalBody.append(alert);
            });
    };

    window.openReasonModal = function openReasonModal(eventId, action, approvalId) {
        const titles = { reject: 'Отклонить мероприятие', cancel: 'Отменить мероприятие', cancel_registration: 'Отменить запись', delete: 'Удалить мероприятие' };
        document.getElementById('reasonEventId').value = eventId;
        document.getElementById('reasonAction').value = action;
        document.getElementById('reasonModal').dataset.approvalId = approvalId || '';
        document.getElementById('reasonText').value = '';
        document.getElementById('reasonModalLabel').textContent = titles[action] || 'Укажите причину';
        const submit = document.getElementById('submitReasonBtn');
        submit.textContent = action === 'delete' ? 'Удалить' : action === 'cancel_registration' ? 'Отменить запись' : action === 'cancel' ? 'Отменить' : 'Отклонить';
        closeDialog('eventModal');
        openDialog('reasonModal');
        setTimeout(() => document.getElementById('reasonText')?.focus(), 0);
    };

    window.openReviewModal = function openReviewModal(eventId, currentText = '') {
        document.getElementById('reviewEventId').value = eventId;
        document.getElementById('reviewText').value = currentText;
        closeDialog('eventModal');
        openDialog('reviewModal');
        setTimeout(() => document.getElementById('reviewText')?.focus(), 0);
    };

    async function submitReason(eventId, action, reason) {
        const body = action === 'reject' ? { rejection_reason: reason, approval_id: document.getElementById('reasonModal').dataset.approvalId } : action === 'cancel' ? { cancel_reason: reason } : {};
        const url = action === 'reject' ? `/events/reject/${encodeURIComponent(eventId)}`
            : action === 'cancel' ? `/events/cancel/${encodeURIComponent(eventId)}`
            : action === 'cancel_registration' ? `/api/events/${encodeURIComponent(eventId)}/unregister`
            : `/events/delete/${encodeURIComponent(eventId)}`;
        if (action === 'delete' && !window.confirm('Удалить мероприятие без возможности восстановления?')) return;
        try {
            await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            refreshAfterAction(action === 'reject' ? 'Мероприятие отклонено.' : action === 'cancel' ? 'Мероприятие отменено.' : action === 'delete' ? 'Мероприятие удалено.' : 'Запись отменена.');
        } catch (error) { notify(error.message || 'Не удалось выполнить действие', 'danger'); }
    }

    async function submitReview() {
        const eventId = document.getElementById('reviewEventId').value;
        const review = document.getElementById('reviewText').value.trim();
        if (!review) { document.getElementById('reviewText').focus(); return; }
        try {
            await request(`/events/review/${encodeURIComponent(eventId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ review_text: review }) });
            closeDialog('reviewModal'); closeDialog('eventModal'); window.calendar?.refetchEvents(); window.workspace?.refreshBootstrap?.().then(() => window.workspace?.renderCurrent?.()); notify('Отзыв сохранён.');
        } catch (error) { notify(error.message || 'Не удалось сохранить отзыв', 'danger'); }
    }
})();
