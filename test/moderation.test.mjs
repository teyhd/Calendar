import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
const { decideEventModeration } = await import('../app.js');

const firstAdmin = { id: 8, type: 5 };
const secondAdmin = { id: 9, type: 2, roles: [2, 5] };

// Each scripted read represents the current version returned by an InnoDB locking read.
function fixture(eventStatus = 'WAITING_ADMIN', assignment = { id: 51, status: 'pending' }) {
    const calls = [];
    const event = { id: 7, created_by: 3, title: 'Выставка', status: eventStatus };
    const connection = {
        beginTransaction: async () => calls.push('begin'),
        query: async (sql, params) => {
            calls.push([sql, params]);
            if (sql.startsWith('SELECT') && sql.includes('FROM events ')) return [[event]];
            if (sql.startsWith('SELECT') && sql.includes('FROM event_approvals ')) return [assignment ? [assignment] : []];
            assert.match(sql, /^UPDATE (event_approvals|events) SET /);
            return [{ affectedRows: 1 }];
        },
        commit: async () => calls.push('commit'),
        rollback: async () => calls.push('rollback'),
        release: () => calls.push('release')
    };
    return { calls, connection, db: { getConnection: async () => connection } };
}

for (const decision of ['approved', 'rejected']) {
    test(`one assigned administrator finalizes an event as ${decision}`, async () => {
        const { db, calls } = fixture();
        const result = await decideEventModeration(db, secondAdmin, 7, 51, decision, 'Перенести');
        assert.equal(result.changed, true);
        assert.equal(result.event.status, decision.toUpperCase());
        assert.equal(calls[0], 'begin');
        assert.match(calls[1][0], /FROM events WHERE id = \? FOR UPDATE$/);
        assert.deepEqual(calls[1][1], [7]);
        assert.match(calls[2][0], /event_id = \? AND user_id = \? AND role_type = 'admin' FOR UPDATE$/);
        assert.deepEqual(calls[2][1], [7, 9]);
        assert.match(calls[3][0], /^UPDATE event_approvals SET status = \?, comment = \? WHERE id = \?$/);
        assert.deepEqual(calls[3][1], [decision, decision === 'approved' ? null : 'Перенести', 51]);
        assert.match(calls[4][0], decision === 'approved' ? /approved_by = \?/ : /rejected_by = \?.*rejection_reason = \?/);
        assert.deepEqual(calls[4][1], decision === 'approved' ? [9, 7] : [9, 'Перенести', 7]);
        assert.deepEqual(calls.slice(5), ['commit', 'release']);
    });

    test(`a repeat of the winning ${decision} vote has no side effects`, async () => {
        const { db, calls } = fixture(decision.toUpperCase(), { id: 51, status: decision });
        const result = await decideEventModeration(db, firstAdmin, 7, 51, decision, 'Другая причина');
        assert.equal(result.changed, false);
        assert.deepEqual(calls.slice(3), ['commit', 'release']);
    });
}

test('a late approval or rejection cannot overwrite the first decision or change another assignment', async () => {
    for (const finalStatus of ['APPROVED', 'REJECTED', 'CANCELED']) {
        for (const decision of ['approved', 'rejected']) {
            const { db, calls } = fixture(finalStatus);
            await assert.rejects(decideEventModeration(db, secondAdmin, 7, 51, decision, 'Причина'), { status: 409 });
            assert.deepEqual(calls.slice(3), ['rollback', 'release']);
        }
    }
});

test('a missing assignment, an old form, or a stale vote is rejected before either write', async () => {
    for (const [assignment, approvalId, status] of [
        [null, 51, 403],
        [{ id: 53, status: 'pending' }, 51, 409],
        [{ id: 51, status: 'approved' }, 51, 409]
    ]) {
        const { db, calls } = fixture('WAITING_ADMIN', assignment);
        await assert.rejects(decideEventModeration(db, firstAdmin, 7, approvalId, 'rejected', 'Причина'), { status });
        assert.deepEqual(calls.slice(3), ['rollback', 'release']);
    }
    const { db, calls } = fixture();
    await assert.rejects(decideEventModeration(db, { id: 8, type: 4, roles: [2, 4] }, 7, 51, 'approved'), { status: 403 });
    await assert.rejects(decideEventModeration(db, firstAdmin, 7, NaN, 'approved'), { status: 409 });
    assert.deepEqual(calls, []);
});

test('a failed event update rolls back the vote and releases the connection', async () => {
    const { db, calls, connection } = fixture();
    const query = connection.query;
    connection.query = async (sql, params) => {
        if (sql.startsWith('UPDATE events ')) throw new Error('injected write failure');
        return query(sql, params);
    };
    await assert.rejects(decideEventModeration(db, firstAdmin, 7, 51, 'approved'), /injected write failure/);
    assert.match(calls[3][0], /^UPDATE event_approvals/);
    assert.deepEqual(calls.slice(4), ['rollback', 'release']);
});
