import assert from 'node:assert/strict';
import { phoneIdentity } from '../src/lib/phoneIdentity';
import { normalizedPhoneIdentity } from '../functions/src/phoneIdentity';
for (const input of ['70000001', '+591 70000001', '+54 70000001', '0054 70000001']) {
    assert.equal(phoneIdentity(input), normalizedPhoneIdentity(input));
}
assert.equal(phoneIdentity('70000001'), phoneIdentity('+591 70000001'));
assert.equal(phoneIdentity('+54 70000001'), phoneIdentity('0054 70000001'));
assert.notEqual(phoneIdentity('+54 70000001'), phoneIdentity('+591 70000001'));
console.log('PASS exact phone identities preserve country codes without matching international suffixes');
