import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

process.env.NODE_ENV = 'test';
const {
    normalizedEventStatus,
    shouldPublishAfterApproval,
    workspaceURL,
    workspaceDefaultView,
    workspaceNavigation,
    workspaceScopeForView,
    workspaceEventsFor,
    normalizeWorkspaceView,
    eventVisibleTo,
    app
} = await import('../app.js');
const { calendarPool, ssoPool } = await import('../vendor/db.mjs');

test('privacy policy is available without an SSO session', async (t) => {
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const { port } = server.address();
    const requestPublicPage = (pathname) => new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}${pathname}`, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        }).on('error', reject);
    });
    const [privacy, terms] = await Promise.all([requestPublicPage('/privacy'), requestPublicPage('/terms')]);
    assert.equal(privacy.status, 200);
    assert.match(privacy.body, /Политика конфиденциальности/);
    assert.match(privacy.body, /Сервис не читает, не копирует и не изменяет основной/);
    assert.match(privacy.body, /calendar\.app\.created/);
    assert.equal(terms.status, 200);
    assert.match(terms.body, /Условия использования/);
});

test('workspace status filter uses the database WAITING_ADMIN value and accepts the old alias', () => {
    assert.equal(normalizedEventStatus('WAITING'), 'WAITING_ADMIN');
    assert.equal(normalizedEventStatus('waiting_admin'), 'WAITING_ADMIN');
    assert.equal(normalizedEventStatus('unknown'), 'all');
});

test('workspace links normalize legacy scopes into canonical views', () => {
    assert.equal(workspaceURL({ scope: 'all' }), '/?view=calendar');
    assert.equal(workspaceURL({ view: 'calendar' }), '/?view=calendar');
    assert.equal(workspaceURL({ scope: 'moderation', event: 42 }), '/?event=42&view=moderation');
    assert.equal(workspaceURL({ panel: 'analytics' }), '/?view=analytics');
    assert.equal(workspaceScopeForView('history'), 'archive');
});

test('workspace default and visible navigation are role-adaptive', () => {
    const student = { type: 1, permissions: { create_event: false } };
    const teacher = { type: 2, permissions: { create_event: true } };
    const parent = { type: 6, permissions: { view_children: true } };
    const admin = { type: 5, permissions: { create_event: true, moderate_event: true, manage_settings: true, view_analytics: true } };
    assert.equal(workspaceDefaultView(student), 'calendar');
    assert.equal(workspaceDefaultView(teacher), 'mine');
    assert.equal(workspaceDefaultView(parent), 'children');
    assert.equal(workspaceDefaultView(admin), 'calendar');
    assert.equal(workspaceDefaultView(admin, 2), 'moderation');
    assert.equal(normalizeWorkspaceView('moderation', teacher), 'calendar');
    assert.ok(workspaceNavigation(parent).some((item) => item.view === 'children'));
    assert.ok(workspaceNavigation(admin, { pendingCount: 2 }).some((item) => item.view === 'moderation' && item.count === 2));
    assert.ok(workspaceNavigation(student).some((item) => item.view === 'google-calendar'));
    assert.equal(normalizeWorkspaceView('google', student), 'google-calendar');
});

test('administrator calendar visibility includes every event status', async () => {
    const admin = { id: 5, type: 5, permissions: { moderate_event: true } };
    for (const status of ['DRAFT', 'WAITING_ADMIN', 'APPROVED', 'REJECTED', 'CANCELED', 'COMPLETED']) {
        assert.equal(await eventVisibleTo({ created_by: 99, status, is_admin_event: 0 }, admin), true, status);
    }
});

test('calendar periods use Moscow dates and include events already under way', async (t) => {
    const previousService = process.env.SSO_SERVICE_ID;
    process.env.SSO_SERVICE_ID = '15';
    t.after(() => {
        if (previousService === undefined) delete process.env.SSO_SERVICE_ID;
        else process.env.SSO_SERVICE_ID = previousService;
    });
    const planned = [
        [1, new Date('2026-12-27T23:00:00+03:00'), new Date('2026-12-28T01:00:00+03:00')],
        [2, new Date('2026-12-28T00:15:00+03:00'), new Date('2026-12-28T00:45:00+03:00')],
        [3, '2026-12-28 18:00:00', '2026-12-28 20:00:00'],
        [4, new Date('2026-12-29T00:00:00+03:00'), new Date('2026-12-29T01:00:00+03:00')],
        [5, new Date('2026-12-27T22:00:00+03:00'), new Date('2026-12-28T00:00:00+03:00')]
    ].map(([id, start_datetime, end_datetime]) => ({ id, start_datetime, end_datetime, created_by: 99, status: 'APPROVED' }));
    t.mock.method(calendarPool, 'query', async () => [planned]);
    t.mock.method(ssoPool, 'query', async () => [[]]);
    const admin = { id: 5, type: 5, permissions: { moderate_event: true } };
    const period = { from: '2026-12-28', to: '2026-12-28' };
    assert.deepEqual((await workspaceEventsFor(admin, period)).map((event) => event.id), [2, 3]);
    assert.deepEqual((await workspaceEventsFor(admin, { ...period, range: 'overlap' })).map((event) => event.id), [1, 2, 3]);
    assert.deepEqual((await workspaceEventsFor(admin, { ...period, sort: 'start_desc' })).map((event) => event.id), [3, 2]);
});

test('my calendar matches personal audiences and registrations inside existing calendar access', async (t) => {
    const previousService = process.env.SSO_SERVICE_ID;
    process.env.SSO_SERVICE_ID = '15';
    t.after(() => {
        if (previousService === undefined) delete process.env.SSO_SERVICE_ID;
        else process.env.SSO_SERVICE_ID = previousService;
    });
    const child = { id: 80, type: 1, kaf: 42, kaf_name: '5А' };
    const otherChild = { id: 81, type: 1, kaf: 73, kaf_name: '8А' };
    const events = [
        [1, 'class', '42'],
        [2, 'department', '65'],
        [3, 'multiple_classes', '41,42'],
        [4, 'parallel', '5'],
        [5, 'specific_users', '21,22,23,24,25,80'],
        [6, 'all', null],
        [7, 'all', null],
        [8, 'class', '73'],
        [9, 'all', null],
        [10, 'department', '65']
    ].map(([id, target_audience_type, target_audience_id]) => ({
        id, target_audience_type, target_audience_id, status: 'APPROVED',
        created_by: id === 9 ? 21 : 100, is_admin_event: id === 10 ? 1 : 0,
        start_datetime: '2026-12-28 09:00:00'
    }));
    const registrations = [21, 22, 23, 24, 25, 80].map((user_id) => ({ event_id: 7, user_id }));
    registrations.push({ event_id: 8, user_id: 21 });
    t.mock.method(ssoPool, 'query', async (sql) => sql.includes('FROM parents_kids') ? [[child, otherChild]] : [[]]);
    t.mock.method(calendarPool, 'query', async (sql, params) => {
        if (sql.includes('FROM events e')) return [sql.includes('COALESCE(e.is_admin_event') ? events.filter((event) => !event.is_admin_event) : events];
        if (sql.includes('FROM event_participants')) return [registrations.filter((row) => params.includes(row.user_id))];
        return [[]];
    });
    const mine = { view: 'calendar', audience: 'mine' };
    const student = { id: 21, type: 1, kaf: 42, kaf_name: '5А' };
    const parent = { id: 26, type: 6 };
    const ids = (items) => items.map((event) => event.id);
    assert.deepEqual(ids(await workspaceEventsFor(student, mine)), [1, 3, 4, 5, 7]);
    assert.deepEqual(ids(await workspaceEventsFor(student, { view: 'calendar' })), [1, 3, 4, 5, 6, 7, 9]);
    for (const role of [2, 3, 4, 5]) {
        const staff = { id: 20 + role, type: role, kaf: 65, kaf_name: 'Математика' };
        assert.deepEqual(ids(await workspaceEventsFor(staff, mine)), role === 5 ? [2, 5, 7, 10] : [2, 5, 7]);
    }
    assert.deepEqual(ids(await workspaceEventsFor(parent, mine)), [1, 3, 4, 5, 7, 8]);
    assert.deepEqual(ids(await workspaceEventsFor(parent, mine, child)), [1, 3, 4, 5, 7]);
    assert.deepEqual(ids(await workspaceEventsFor(parent, mine, otherChild)), [8]);
});

test('an event is published only when no assigned administrator is still pending', () => {
    assert.equal(shouldPublishAfterApproval(2), false);
    assert.equal(shouldPublishAfterApproval(1), false);
    assert.equal(shouldPublishAfterApproval(0), true);
});
