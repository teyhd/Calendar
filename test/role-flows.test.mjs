import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';

process.env.NODE_ENV = 'test';
const { app, workspaceEventPageFor } = await import('../app.js');
const { signSessionForTest, calendarPermissions } = await import('../vendor/auth.mjs');
const { calendarPool, ssoPool } = await import('../vendor/db.mjs');

test('calendar reads and writes honor the six role boundaries', async (t) => {
    process.env.SSO_SERVICE_ID = '15';
    process.env.AUTH_SESSION_COOKIE_NAME = 'calendar.sid';
    process.env.AUTH_SESSION_SECRET = randomBytes(32).toString('hex');
    process.env.SSO_REQUIRE_REVOCABLE = '0';

    const makePerson = (id, type, roles = [type]) => ({ id, type, roles, name: `Участник ${id}` });
    const student = makePerson(101, 1);
    const teacher = makePerson(102, 2);
    const mentor = makePerson(103, 3);
    const tutor = makePerson(104, 4);
    const admin = makePerson(105, 5);
    const parent = makePerson(106, 6);
    const teacherParent = makePerson(107, 2, [2, 6]);
    const teacherAdmin = makePerson(108, 2, [2, 5]);
    const firstChild = { ...makePerson(201, 1), name: 'Ребёнок А', kaf: 14, kaf_name: '5А' };
    const secondChild = { ...makePerson(202, 1), name: 'Ребёнок Б', kaf: 15, kaf_name: '6А' };
    const otherChild = { ...makePerson(203, 1), name: 'Посторонний ученик' };
    const people = [student, teacher, mentor, tutor, admin, parent, teacherParent, teacherAdmin, firstChild, secondChild, otherChild];
    const parents = new Map([[parent.id, [firstChild, secondChild]], [teacherParent.id, [firstChild]]]);

    const event = (id, overrides = {}) => ({
        id,
        title: `Событие ${id}`,
        created_by: teacher.id,
        status: 'APPROVED',
        approved_by: admin.id,
        target_audience_type: 'all',
        target_audience_id: null,
        event_type_id: 1,
        start_datetime: `2099-12-${String(10 + id).padStart(2, '0')} 10:00:00`,
        end_datetime: `2099-12-${String(10 + id).padStart(2, '0')} 11:00:00`,
        is_admin_event: 0,
        is_registration_enabled: 1,
        ...overrides
    });
    const classEvent = { target_audience_type: 'class', target_audience_id: firstChild.kaf };
    const events = [
        event(1),
        event(2, classEvent),
        event(3, { status: 'WAITING_ADMIN', approved_by: null, responsible_ids: String(tutor.id) }),
        event(4, { status: 'CANCELED', approved_by: null }),
        event(5, { status: 'CANCELED' }),
        event(6, { ...classEvent, status: 'COMPLETED', responsible_ids: String(tutor.id) }),
        event(7, { is_admin_event: 1 }),
        event(8, { ...classEvent, is_registration_enabled: 0 }),
        event(9, { title: 'Выставка', event_type_id: 2 }),
        event(10, { status: 'COMPLETED' }),
        event(11, { target_audience_type: 'specific_users', target_audience_id: `${parent.id},${otherChild.id}` }),
        event(12, { start_datetime: '2020-12-01 10:00:00', end_datetime: '2020-12-01 11:00:00' })
    ];
    const registrations = new Set([`1:${otherChild.id}`, `8:${firstChild.id}`, `8:${secondChild.id}`]);
    const getEvent = (id) => events.find((item) => item.id === Number(id));
    const getPerson = (id) => people.find((person) => person.id === Number(id));
    const approvals = new Map([[admin.id, 88], [teacherAdmin.id, 89]]);
    const getAssignment = (eventId, personId) => eventId === 3 ? approvals.get(personId) : undefined;
    let replacedAssignment = false;
    const participantRows = (eventId) => [...registrations].map((key) => key.split(':').map(Number))
        .filter(([id]) => id === Number(eventId)).map(([, user_id]) => ({ user_id }));

    t.mock.method(ssoPool, 'query', async (sql, params = []) => {
        if (sql.includes('AS granted_role')) {
            const person = getPerson(params[0]);
            return [person ? person.roles.map((granted_role) => ({ ...person, granted_role })) : []];
        }
        if (sql.includes('SELECT DISTINCT r.role_id')) return [(getPerson(params[0])?.roles || []).map((role_id) => ({ role_id }))];
        if (sql.includes('FROM parents_kids')) return [parents.get(Number(params[0])) || []];
        if (sql.includes('FROM kaf_name')) return [[{ id: firstChild.kaf, name: firstChild.kaf_name }]];
        if (sql.includes('WHERE u.id IN')) return [params.slice(0, -1).map(getPerson).filter(Boolean)];
        if (sql.includes('WHERE u.id = ?')) return [[getPerson(params[0])].filter(Boolean)];
        assert.fail(`Неожиданный запрос SSO: ${sql}`);
    });
    t.mock.method(calendarPool, 'query', async (sql, params = []) => {
        if (sql.includes('WHERE e.id = ?') && sql.includes('SELECT e.*')) {
            const item = getEvent(params.at(-1));
            return [item ? [{ ...item, assigned_approval_id: params.length === 2 ? getAssignment(item.id, params[0]) ?? null : null }] : []];
        }
        if (sql.includes('SELECT e.*') && sql.includes('FROM events e')) {
            if (sql.includes('a.id AS assigned_approval_id')) return [[{ ...getEvent(3), assigned_approval_id: getAssignment(3, params[0]) }]];
            if (sql.includes('COALESCE(e.is_admin_event')) return [events.filter((item) => item.status === 'APPROVED' && !item.is_admin_event)];
            return [events];
        }
        if (sql.includes('FROM notifications')) return [[]];
        if (sql.includes('SELECT id FROM event_approvals')) {
            const id = getAssignment(...params);
            return [id ? [{ id: replacedAssignment ? id + 1 : id }] : []];
        }
        if (sql.includes('SELECT DISTINCT event_id FROM event_participants')) {
            return [[...registrations].map((key) => key.split(':').map(Number))
                .filter(([, userId]) => params.includes(userId)).map(([event_id]) => ({ event_id }))];
        }
        if (sql.includes('SELECT event_id, user_id FROM event_participants')) {
            return [params.flatMap((event_id) => participantRows(event_id).map((row) => ({ event_id, ...row })))];
        }
        if (sql.includes('SELECT id FROM event_participants')) return [registrations.has(params.join(':')) ? [{ id: 81 }] : []];
        if (sql.startsWith('SELECT user_id') && sql.includes('FROM event_participants')) return [participantRows(params[0])];
        if (sql.startsWith('INSERT INTO event_participants')) {
            assert.match(sql, /e\.status = 'APPROVED'/);
            assert.match(sql, /e\.is_registration_enabled = 1/);
            assert.match(sql, /e\.end_datetime > \?/);
            assert.match(sql, /e\.target_audience_id <=> \?/);
            const [userId, eventId] = params;
            registrations.add(`${eventId}:${userId}`);
            return [{ affectedRows: 1 }];
        }
        if (sql.startsWith('DELETE ep FROM event_participants')) {
            assert.match(sql, /e\.status = 'APPROVED'/);
            return [{ affectedRows: Number(registrations.delete(params.join(':'))) }];
        }
        if (sql.startsWith('UPDATE events SET review_text')) {
            assert.match(sql, /status = 'COMPLETED'/);
            const [review_text, review_author_id, eventId] = params;
            Object.assign(getEvent(eventId), { review_text, review_author_id });
            return [{ affectedRows: 1 }];
        }
        assert.fail(`Неожиданный запрос Calendar: ${sql}`);
    });

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (person, path, body) => {
        const session = signSessionForTest({ uid: person.id, role_id: person.type, claimed_roles: person.roles,
            exp: Math.floor(Date.now() / 1000) + 60 }, process.env.AUTH_SESSION_SECRET);
        return fetch(base + path, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { cookie: `calendar.sid=${session}`, accept: 'application/json', 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            redirect: 'manual'
        });
    };
    const lookup = (person, id, suffix = '', body) => request(person, `/api/events/${id}${suffix}`, body);
    const expectStatus = async (result, status) => {
        const response = await result;
        const payload = await response.text();
        assert.equal(response.status, status, payload);
        return payload.startsWith('{') || payload.startsWith('[') ? JSON.parse(payload) : payload;
    };

    await t.test('each role can open its entries and the history respects publication', async () => {
        for (const person of [student, teacher, mentor, tutor, admin, parent]) await expectStatus(lookup(person, 1), 200);
        for (const person of [student, mentor, tutor, parent]) {
            await expectStatus(lookup(person, 3), 404);
            await expectStatus(lookup(person, 4), 404);
            await expectStatus(lookup(person, 5), 200);
            await expectStatus(lookup(person, 7), 404);
        }
        await expectStatus(lookup(teacher, 3), 200);
        const assigned = await expectStatus(lookup(admin, 3), 200);
        assert.equal(assigned.can_approve_assigned, true);
        assert.equal(assigned.assigned_approval_id, 88);
        const queue = await expectStatus(request(admin, '/api/workspace/events?view=moderation'), 200);
        assert.deepEqual(queue.items.map(({ id, assigned_approval_id }) => [id, assigned_approval_id]), [[3, 88]]);
        const secondaryAdmin = await expectStatus(lookup(teacherAdmin, 3), 200);
        assert.equal(secondaryAdmin.assigned_approval_id, 89);
        await expectStatus(lookup({ ...teacherAdmin, roles: [2] }, 3), 404);
        replacedAssignment = true;
        assert.equal((await expectStatus(lookup(admin, 3), 200)).can_approve_assigned, false);
        replacedAssignment = false;
        const history = await expectStatus(request(student, '/api/workspace/events?view=history'), 200);
        assert.deepEqual(history.items.map(({ id }) => id), [5, 10]);
        const teacherEntries = await expectStatus(request(teacher, '/api/workspace/events?view=mine'), 200);
        assert.ok(teacherEntries.items.some(({ id }) => id === 3));
        const familyEntries = await expectStatus(request(parent, '/api/workspace/events?view=children'), 200);
        assert.equal(familyEntries.items.find(({ id }) => id === 2).child_name, firstChild.name);
        assert.equal(familyEntries.items.find(({ id }) => id === 8).child_name, `${firstChild.name}, ${secondChild.name}`);
    });

    await t.test('a parent sees personal invitations and readers cannot see other invitees', async () => {
        const detail = await expectStatus(lookup(parent, 11), 200);
        assert.equal(detail.target_audience_id, null);
        assert.equal(detail.audience_name, '');
        await expectStatus(lookup(parent, 11, `?child_id=${firstChild.id}`), 404);
        for (const person of [teacher, admin]) {
            const full = await expectStatus(lookup(person, 11), 200);
            assert.match(full.audience_name, /Посторонний ученик/);
        }
        const personal = await expectStatus(request(parent, '/api/workspace/events?audience=mine'), 200);
        assert.equal(personal.items.find(({ id }) => id === 11).target_audience_id, null);
        const search = await expectStatus(request(parent, '/api/workspace/events?search=' + encodeURIComponent(otherChild.name)), 200);
        assert.deepEqual(search.items, []);
    });

    await t.test('filters preserve the date range and reject invalid pagination dimensions', async () => {
        const actor = { ...student, permissions: calendarPermissions(student.type) };
        const results = await workspaceEventPageFor(actor, { status: 'approved', type: '2', search: 'ВЫСТАВ', from: '2099-12-19', to: '2099-12-19', page: 'Infinity', page_size: '1.9' });
        assert.deepEqual(results.items.map(({ id }) => id), [9]);
        assert.equal(results.page, 1);
        assert.equal(results.page_size, 24);
        const nextPage = await workspaceEventPageFor(actor, { status: 'APPROVED', sort: 'start_asc', from: '2099-12-11', page: '2', page_size: '1' });
        assert.deepEqual(nextPage.items.map(({ id }) => id), [9]);
        assert.equal(nextPage.total, 2);
    });

    await t.test('student and parent registration use the same validated participant', async () => {
        const initial = await expectStatus(lookup(student, 1, '/is-registered'), 200);
        assert.deepEqual(initial, { registered: false, can_register: true, can_unregister: false });
        await expectStatus(lookup(student, 1, '/register', {}), 200);
        assert.equal((await expectStatus(lookup(student, 1, '/is-registered'), 200)).registered, true);
        await expectStatus(lookup(student, 1, '/unregister', {}), 200);

        for (const person of [teacher, mentor, tutor, admin]) await expectStatus(lookup(person, 1, '/register', {}), 403);
        await expectStatus(lookup(admin, 3, '/register', {}), 403);
        await expectStatus(lookup(student, 10, '/register', {}), 403);
        await expectStatus(lookup(student, 12, '/register', {}), 403);
        assert.equal((await expectStatus(lookup(student, 12, '/is-registered'), 200)).can_register, false);
        await expectStatus(lookup(parent, 1, '/is-registered'), 400);
        await expectStatus(lookup(parent, 1, `/is-registered?child_id=${otherChild.id}`), 403);
        await expectStatus(lookup(teacherParent, 1, '/register', { child_id: otherChild.id }), 403);
        await expectStatus(lookup(teacherParent, 1, '/unregister', { child_id: otherChild.id }), 403);
        await expectStatus(lookup(parent, 1, `/register?child_id=${firstChild.id}`, { child_id: secondChild.id }), 400);
        await expectStatus(lookup(parent, 2, `/is-registered?child_id=${secondChild.id}`), 404);
        assert.equal((await expectStatus(lookup(parent, 2, '/register', { child_id: firstChild.id }), 200)).participant_id, firstChild.id);
        assert.equal((await expectStatus(lookup(teacherParent, 2, `/is-registered?child_id=${firstChild.id}`), 200)).registered, true);
        await expectStatus(lookup(teacherParent, 2, '/unregister', { child_id: firstChild.id }), 200);

        await expectStatus(lookup(teacherParent, 2, `?child_id=${firstChild.id}`), 200);
        await expectStatus(lookup(teacherParent, 2, `?child_id=${secondChild.id}`), 403);
        await expectStatus(lookup({ ...teacherParent, roles: [2] }, 8), 404);
        await expectStatus(lookup(parent, 4, `?child_id=${firstChild.id}`), 404);
        await expectStatus(lookup(parent, 8, `?child_id=${secondChild.id}`), 200);
        const existing = await expectStatus(lookup(parent, 8, `/is-registered?child_id=${secondChild.id}`), 200);
        assert.deepEqual(existing, { registered: true, can_register: false, can_unregister: true });
        await expectStatus(lookup(parent, 8, '/unregister', { child_id: secondChild.id }), 200);
        assert.ok(registrations.has(`1:${otherChild.id}`));
    });

    await t.test('participant names and review edits are restricted by role and event status', async () => {
        for (const person of [student, mentor, tutor, parent]) await expectStatus(lookup(person, 1, '/participants'), 404);
        for (const person of [teacher, admin]) {
            const roster = await expectStatus(lookup(person, 1, '/participants'), 200);
            assert.equal(roster[0].user_name, otherChild.name);
        }
        assert.equal((await expectStatus(lookup(tutor, 6), 200)).can_review, true);
        assert.equal((await expectStatus(lookup(firstChild, 6), 200)).can_review, false);
        await expectStatus(request(teacher, '/events/review/1', { review_text: 'Рано' }), 400);
        await expectStatus(request(firstChild, '/events/review/6', { review_text: 'Нет прав' }), 403);
        await expectStatus(request(tutor, '/events/review/6', { review_text: ['Некорректный тип'] }), 400);
        await expectStatus(request(tutor, '/events/review/6', { review_text: ' Состоялось ' }), 200);
        assert.equal(getEvent(6).review_text, 'Состоялось');
        assert.equal(getEvent(6).review_author_id, tutor.id);
        await expectStatus(request(admin, '/events/review/6', { review_text: 'Дополнено администратором' }), 200);
        const reviews = await expectStatus(request(firstChild, '/api/workspace/events?view=reviews'), 200);
        assert.deepEqual(reviews.items.map(({ id }) => id), [6]);
    });
});
