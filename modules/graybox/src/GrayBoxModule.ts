import { requireOptionalNativeModule } from 'expo';
import * as LocalAuthentication from 'expo-local-authentication';

// Mobium's gray box, in the app. The native module writes the app's busy
// state to the device log when the app was launched with the gray box on,
// and does nothing otherwise. A no-op where the native module is absent.
//
// Hooks are the way in: register a function by name, and a test calls it
// with `mobium hook <name> [args...]` or any client's hook(), getting back
// what it returns. Calls arrive only in a gray-box launch. A hook in a
// shipped build would be a back door, so register hooks only in builds made
// for testing.
type Call = { id: string; hook: string; args: (string | null)[] };
type Native = {
  busy(tag: string): void;
  idle(tag: string): void;
  answer(id: string, ok: boolean, payload: string): void;
  biometricSeam?(): boolean;
  biometricLine?(what: string): void;
  addListener(event: 'onHook', listener: (call: Call) => void): { remove(): void };
};
const native = requireOptionalNativeModule<Native>('GrayBox');

type Hook = (...args: (string | null)[]) => unknown | Promise<unknown>;
const hooks = new Map<string, Hook>();

// A hook's work is work like any other: busy while it runs, and idle only
// two frames after it answers, once what it changed is on screen — or the
// test's next tap lands on the screen the hook is replacing.
async function handle(call: Call) {
  if (call.hook === BIOMETRIC_HOOK) {
    answerBiometric(call);
    return;
  }
  const tag = `hook:${call.hook}`;
  native?.busy(tag);
  const done = () => requestAnimationFrame(() => requestAnimationFrame(() => native?.idle(tag)));
  const hook = hooks.get(call.hook);
  if (!hook) {
    const known = [...hooks.keys()].sort().join(', ') || 'none';
    native?.answer(call.id, false, `no hook named ${call.hook}; registered: ${known}`);
    done();
    return;
  }
  try {
    const result = await hook(...call.args);
    native?.answer(call.id, true, JSON.stringify(result ?? null));
  } catch (e) {
    native?.answer(call.id, false, e instanceof Error ? e.message : String(e));
  }
  done();
}

native?.addListener('onHook', (call) => { void handle(call); });

// Biometrics through the gray box: a sign-in a test answers, on a real phone,
// where nothing outside the phone can present a face or a finger to the OS.
//
// authenticate takes LocalAuthentication.authenticateAsync's options and
// returns its result, so the app's handling code is the code that ships. It
// is the platform's prompt, unchanged, unless all three gates hold:
//
//   1. the build: the native side was compiled with MOBIUM_GRAYBOX_BIOMETRICS,
//      which is off unless the test build turns it on — a release build
//      cannot be answered, whatever it is launched with;
//   2. the launch: a gray-box launch;
//   3. a real phone: a simulator or an emulator keeps the OS's prompt, which
//      Mobium presents a face or finger to directly.
//
// Then no prompt is drawn. The library writes `biometric asking kind=<k>` to
// the device log, and the test answers with `mobium biometric match`,
// `nomatch` or `cancel`. It fails closed: no answer within a minute is a
// failure, `no_answer`, never a success. The third nomatch in one sign-in
// locks out, as the decision record chose.
//
// What it cannot do: open a Keychain item or Keystore key that needs a real
// biometric. The OS and the secure enclave enforce those; reading one still
// raises the real prompt.
export type AuthResult =
  | { success: true }
  | { success: false; error: LocalAuthentication.LocalAuthenticationError | 'no_answer'; warning?: string };

const BIOMETRIC_HOOK = 'mobium.biometric';
const BIOMETRIC_ANSWER_MS = 60_000;
const BIOMETRIC_LOCKOUT = 3;

type Asking = { resolve: (r: AuthResult) => void; failures: number; timer: ReturnType<typeof setTimeout> };
let asking: Asking | null = null;

function seamOn(): boolean {
  return native?.biometricSeam?.() === true;
}

function end(r: AuthResult, outcome: string) {
  const a = asking;
  if (!a) return;
  asking = null;
  clearTimeout(a.timer);
  native?.biometricLine?.(`answered ${outcome}`);
  a.resolve(r);
}

async function kindOf(): Promise<string> {
  try {
    const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
    return types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION) &&
      !types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT) ? 'face' : 'fingerprint';
  } catch {
    return 'unknown';
  }
}

async function authenticate(options?: LocalAuthentication.LocalAuthenticationOptions): Promise<AuthResult> {
  if (!seamOn()) {
    return LocalAuthentication.authenticateAsync(options);
  }
  // One sign-in at a time, as the platform allows: a new one ends the last.
  end({ success: false, error: 'app_cancel' }, 'app_cancel');
  const kind = await kindOf();
  return new Promise<AuthResult>(resolve => {
    asking = {
      resolve,
      failures: 0,
      timer: setTimeout(() => end({ success: false, error: 'no_answer',
        warning: 'the test did not answer through the gray box' }, 'no_answer'), BIOMETRIC_ANSWER_MS),
    };
    native?.biometricLine?.(`asking kind=${kind}`);
  });
}

// answerBiometric takes the test's answer to the sign-in that is asking. Its
// reply says what the answer did, and whether the sign-in ended.
function answerBiometric(call: Call) {
  const reply = (ok: boolean, payload: unknown) =>
    native?.answer(call.id, ok, ok ? JSON.stringify(payload) : String(payload));
  if (!seamOn()) {
    reply(false, 'this build does not answer biometrics through the gray box');
    return;
  }
  if (!asking) {
    reply(false, 'nothing is asking for a biometric');
    return;
  }
  switch (call.args[0]) {
    case 'match':
      end({ success: true }, 'success');
      reply(true, { outcome: 'success', ended: true });
      return;
    case 'nomatch':
      asking.failures++;
      if (asking.failures >= BIOMETRIC_LOCKOUT) {
        end({ success: false, error: 'lockout' }, 'lockout');
        reply(true, { outcome: 'lockout', ended: true, failures: BIOMETRIC_LOCKOUT });
        return;
      }
      native?.biometricLine?.('not_recognized');
      reply(true, { outcome: 'not_recognized', ended: false, failures: asking.failures });
      return;
    case 'cancel':
      end({ success: false, error: 'user_cancel' }, 'user_cancel');
      reply(true, { outcome: 'user_cancel', ended: true });
      return;
    default:
      reply(false, `a biometric answer is match, nomatch or cancel, not ${String(call.args[0])}`);
  }
}

export default {
  busy: (tag: string) => native?.busy(tag),
  idle: (tag: string) => native?.idle(tag),
  /** Registers a hook a test can call by name; registering a name again replaces it. */
  register: (name: string, hook: Hook) => {
    if (name === BIOMETRIC_HOOK) throw new Error(`${BIOMETRIC_HOOK} is the gray box's own`);
    hooks.set(name, hook);
  },
  /** LocalAuthentication.authenticateAsync, answered by the test in a gray-box launch of a test build on a real phone. */
  authenticate,
  /** Whether authenticate is answered by the test here, rather than by the platform's prompt. */
  biometricsAnswered: seamOn,
};
