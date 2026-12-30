# SevaCare server

The backend of SevaCare, a hospital ERP for everyone in a hospital: chairman, board, administrators, doctors, nurses, front desk, billing, insurance desk, pharmacy, lab, ward support, patients and their attenders. Node, PostgreSQL, and notifications by Firebase.

- Website: [Seva-care-frontend-angular-](https://github.com/Thanmai950/Seva-care-frontend-angular-) (Angular)
- Android app: [Seva-care-android-](https://github.com/Thanmai950/Seva-care-android-) (Kotlin, Jetpack Compose)

## Try it

You need Node 22.12 or newer. Clone this repository and the website next to each other.

```sh
cd Seva-care-frontend-angular- && npm install && npm run build
cd ../Seva-care-backend- && npm install
WEB_DIR=../Seva-care-frontend-angular-/dist/browser npm run demo
```

Open http://localhost:4000, press **Sign in** and choose any sample person, or type a number from [the list](#sample-logins). Everything in the sample is invented and payments are practice ones. Without `DATABASE_URL` it keeps a small built-in PostgreSQL in `.data`; delete that folder to start fresh.

## Sample logins

Everyone in the sample hospital is invented. Sign in with a number below and the OTP **123456**, or choose Password and use **Seva@123**. Both work only when the server runs as the sample hospital, never at a real one.

| Who | Name | Mobile number |
| --- | --- | --- |
| Chairman | Raghunath Pai | 90000 00001 |
| Board member | Sudha Raman | 90000 00002 |
| Administrator | Imran Sheikh | 90000 00003 |
| Doctor, surgery | Dr Meera Nair | 90000 00004 |
| Nurse | Lakshmi Prasad | 90000 00005 |
| Front desk | Kavya Reddy | 90000 00006 |
| Billing desk | Joseph Mathew | 90000 00007 |
| Insurance desk | Neha Kulkarni | 90000 00008 |
| Pharmacy | Ravi Teja | 90000 00009 |
| Lab and blood bank | Anita Das | 90000 00010 |
| Ward support | Manju Gowda | 90000 00011 |
| Patient, admitted, with insurance | Suresh Kumar | 90000 00012 |
| Attender, health and bills | Divya Suresh | 90000 00013 |
| Attender, bills only | Arun Suresh | 90000 00014 |
| Patient, seeing a doctor today | Asha Menon | 90000 00015 |
| Doctor, general medicine | Dr Arjun Rao | 90000 00016 |
| Doctor, children | Dr Fathima Begum | 90000 00017 |
| Doctor, heart | Dr Vikram Shetty | 90000 00018 |
| Board member | Zubeda Merchant | 90000 00019 |
| Board member | Thomas Kurian | 90000 00020 |

Any other number signs in as a new patient.

## Run it for a hospital

1. Copy `.env.example` to `.env` and fill it in.
2. With Docker, which also builds the website: `DB_PASSWORD=<a strong password> docker compose up -d`. Without: build the website, copy its `dist/browser` to `website`, then `npm ci && npm start` with your own PostgreSQL.
3. Put an HTTPS proxy (Caddy, Nginx or your host's own) in front of port 4000. It must pass WebSocket connections for `/live`. If you use no proxy, leave `TRUST_PROXY` empty.
4. Sign in with `FIRST_ADMIN_PHONE` and follow **Setup**: hospital details, wards and beds, prices, medicines, staff, insurers, open. Price and staff lists can be pasted from a spreadsheet.
5. Add the chairman under Staff. From then on only the chairman changes who is on the board and the approval limit.
6. Back up the database every day and practise restoring it.

Each hospital runs its own copy with its own database, so one hospital can never see another's patients. Tables are created on first start. The server refuses to start in production in demo mode, without a database, or without an SMS service. A clinic can switch off wards, insurance, pharmacy, lab, theatres or the blood bank, and those screens disappear.

### Notifications (Firebase)

Without Firebase the app still shows every notice inside it. To also reach a phone in a pocket:

1. Make a project at https://console.firebase.google.com. The free plan is enough for messages.
2. **Project settings, General, Your apps:** add a **web app**, and an **Android app** with the package name `com.sevacare.app` (or `com.sevacare.app.trial` for the trial app).
3. Fill in `.env`: `FIREBASE_PROJECT_ID`, `FIREBASE_API_KEY` and `FIREBASE_SENDER_ID` from the web app's settings, its `appId` as `FIREBASE_WEB_APP_ID`, and the Android app's id as `FIREBASE_ANDROID_APP_ID`.
4. **Cloud Messaging, Web Push certificates:** make a key pair and copy it to `FIREBASE_VAPID_KEY`.
5. **Service accounts:** generate a private key. Keep the file on the server only, outside this folder, and put its path in `FIREBASE_SERVICE_ACCOUNT`.

People switch notifications on for each phone from the bell. A message never names a patient's illness, because it can be read on a locked screen.

### Text messages

Most Indian providers need a registered (DLT) message template. The server sends `{"to": "+91…", "code": "123456"}` to `SMS_URL`. If your provider wants another shape, change `smsBy` in `src/http/integrations.ts`.

### Razorpay

Create a webhook to `https://<your address>/webhooks/razorpay` for the event `payment_link.paid`, and use its secret as `RAZORPAY_WEBHOOK_SECRET`. A bill is marked paid only by that signed message. Refunds are recorded in the app; the money itself is returned from the Razorpay dashboard or the cash desk.

## Connected hospitals

A patient gets a code at hospital B, types it under **Bring from a hospital** at hospital A, and B's visits, tests, vaccines and allergies are copied into their record at A. The date of birth must match, only the hospitals listed here can be asked, and the patient sees at B who opened the record.

In `.env`, list the others by name and address: `CONNECTED_HOSPITALS=City Care=https://care.city.example, Lake View=https://care.lakeview.example`. Each hospital keeps its own database. In the sample hospital, two invented hospitals can be tried with the code 11111-11111. This is SevaCare's own link. It is not the national ABDM network.

## How the apps talk to it

`POST /api/<action>` with a JSON body and `Authorization: Bearer <token>`. Errors are `{code, message}`. `/live` is a WebSocket: send the token, then hear `changed` when something the person can see has changed. Work saved without internet is sent later with `x-once` (a key, so it counts once) and `x-at` (when it was done); anything older than a day is refused.

## How it is arranged

| Folder | What is in it |
| --- | --- |
| `src/core/` | Every hospital rule: who may do what, visits, bills, insurance, discharge. No network or database code |
| `src/core/actions/` | One file for each part of the hospital |
| `src/http/` | Web server, PostgreSQL, SMS, Razorpay, Firebase |
| `tests/` | The rules, run in memory, on the built-in database and on PostgreSQL . `scenarios.test.ts` follows ten real situations from start to finish across all the roles |
| `tools/` | Writes the files the Android app shares with the server |

```sh
npm run check   # types
npm test        # add TEST_DATABASE_URL and TEST_DATABASE_URL_2, two empty databases, to also test on PostgreSQL
```

After changing words, icons, names or rules, update the two apps, cloned next to this repository: `npm run android:shared && npm run android:sample` here, and `npm run shared` in the website.

## Before real patients use it

- Try it with real staff on one ward, and have a clinician approve the clinical screens. The allergy stop compares names only; it is not a drug interaction checker.
- Have Hindi, Kannada and Telugu checked by native speakers.
- Have the blood bank officer approve the blood rules. The app refuses wrong groups and expired bags, but the lab's own crossmatch decides.
- Check that the name SevaCare is free to use as a trademark, web address and app name.
- Get an independent security test, and legal advice on the DPDP Act and medical record rules.
- Check bill and insurance results against your own past bills. Policies differ.

## Not included yet

- Insurance requests are recorded by the insurance desk, not sent electronically. Sending them needs registration on the National Health Claims Exchange.
- Salaries are worked out from the monthly salary, unpaid days, additions and cuts. PF, ESI and tax are not calculated, and no money is moved.
- The ABHA number is stored but not linked to ABDM. Phone numbers, rupees and tax year follow India.
- No radiology images, video visits or iPhone app.
- One server at a time. Running several needs a shared channel for live updates.
