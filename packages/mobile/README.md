# ytimesy for iOS and Android

The phone app: threads, live chats, approvals and pull requests. One Expo
(React Native) codebase, native on both systems. It has no server of its own:
it calls the web app's server functions and follows a chat over the same live
socket, and it shares the web app's rules by importing `src/domain` as
`#/domain/*`.

## Run it

```sh
pnpm install
pnpm mock                       # a made-up server on 127.0.0.1:8787
EXPO_PUBLIC_YTIMESY_URL=http://127.0.0.1:8787 \
EXPO_PUBLIC_YTIMESY_SESSION=better-auth.session_token=test \
pnpm start --port 8090
```

Open it in Expo Go. On an Android emulator run `adb reverse tcp:8090 tcp:8090`
and `adb reverse tcp:8787 tcp:8787` first. Without the two variables the app
talks to ytimesy.com and asks you to sign in. The session variable is read in
development only.

## Check it

- `pnpm typecheck` and `pnpm test`
- `PHONE_HARNESS_PLATFORM=android phone-harness < e2e/journeys.py` drives the
  app on an Android emulator like a person does; `ONLY=push,merge` picks
  journeys.
- `e2e/android.sh <app.apk>` runs the same journeys on a release build, sign-in
  through the browser included. CI does this for each change to the app
  (`.github/workflows/mobile-android.yml`).
- `gh workflow run mobile-android.yml --ref main -f phone=true` builds the app for
  real phones against ytimesy.com, signed with the permanent key (the artifact
  `android-phone`). Every later build must carry the same certificate.
- `e2e/ios.sh` drives the app on the iOS simulator.
- `src/features/sessions/mobile-server-functions.test.ts` in the repository
  fails when a server function the app calls is moved or renamed.

## Where things are

- `src/app`: screens, one file per route
- `src/components`: what screens are made of
- `src/stores`: the thread list, and one store per open chat
- `src/lib`: the wire, sign-in, storage and pure helpers
