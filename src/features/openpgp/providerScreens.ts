import { openPgp } from '../../../modules/openpgp';

/** A password screen can follow a permission or key screen, but not forever. */
const MAX_SCREENS = 4;

let previous: Promise<unknown> = Promise.resolve();

/** Operations run one at a time: the provider can only show one screen. */
export function inTurn<T>(operation: () => Promise<T>): Promise<T> {
  const next = previous.catch(() => undefined).then(operation);
  previous = next;
  return next;
}

/**
 * Runs a request to the provider, showing the screens it asks for and repeating the request after each.
 *
 * Returns null if the user left a screen without completing it, or if `wanted` said no.
 */
export function withScreens<R extends { kind: string; screen?: string | null }>(
  request: (answered: string | null) => Promise<R>,
  wanted: () => boolean = () => true,
): Promise<R | null> {
  return inTurn(async () => {
    if (!wanted()) return null;
    let answered: string | null = null;
    for (let screens = 0; ; screens++) {
      const reply = await request(answered);
      if (reply.kind !== 'interaction' || !reply.screen || screens === MAX_SCREENS) return reply;
      if (!(await openPgp!.openProviderScreen(reply.screen))) return null;
      answered = reply.screen;
    }
  });
}
