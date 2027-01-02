# SevaCare server

The backend of SevaCare, a hospital ERP for everyone in a hospital: chairman, board, administrators, doctors, nurses, front desk, billing, insurance desk, pharmacy, lab, X-ray and scan room, ward support, ambulance drivers, patients and their attenders. Node, PostgreSQL, and notifications by Firebase.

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
| X-ray and scan room | Salim Pasha | 90000 00021 |
| Radiologist, signs X-ray and scan reports | Dr Kiran Joshi | 90000 00022 |
| Pathologist, signs blood reports | Dr Leela Thomas | 90000 00023 |
| Ambulance driver, free now | Basava Naik | 90000 00024 |
| Ambulance driver, out on a trip | Yogesh Kumar | 90000 00025 |
| Insurance company, sample of Star Health | Farida Contractor | 90000 00026 |
| Insurance company, sample of HDFC ERGO | Mohit Bansal | 90000 00027 |

The insurance companies carry real names so a demonstration feels familiar. They are not connected and decide nothing here, and no real money moves.

Any other number signs in as a new patient.

## Run it for a hospital

1. Copy `.env.example` to `.env` and fill it in.
2. With Docker, which also builds the website: `DB_PASSWORD=<a strong password> docker compose up -d`. Without: build the website, copy its `dist/browser` to `website`, then `npm ci && npm start` with your own PostgreSQL.
3. Put an HTTPS proxy (Caddy, Nginx or your host's own) in front of port 4000. It must pass WebSocket connections for `/live`. `TRUST_PROXY` is the number of proxies in front, usually 1. If you use no proxy, leave it empty.
4. Sign in with `FIRST_ADMIN_PHONE` and follow **Setup**: hospital details, wards and beds, prices, medicines, staff, insurers, open. Price and staff lists can be pasted from a spreadsheet.
5. Add the chairman under Staff. From then on only the chairman changes who is on the board and the approval limit.
6. Back up the database every day and practise restoring it.

Each hospital runs its own copy with its own database, so one hospital can never see another's patients. Tables are created on first start. The server refuses to start in production in demo mode, without a database, or without an SMS service. A clinic can switch off wards, insurance, pharmacy, lab, theatres, the blood bank or ambulances, and those screens disappear.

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

## Blood tests, X-rays and scans

1. The **doctor** orders a test or scan from the chart, with a reason, and marks it urgent if it is.
2. **Blood and urine:** the nurse takes the sample in a ward, the lab takes it from an outpatient. The app gives it a number for the tube. The lab enters the values, and the server marks high, low and dangerous ones. A sample that cannot be used goes back with a reason.
3. **X-ray and scan:** the room gives a time, which the patient sees with how to prepare. The safety questions come first (pregnancy, metal, dye, Form F for an ultrasound in pregnancy). Then the pictures are added.
4. A **doctor who signs** (Staff, *Signs reports*) checks the report, signs it or sends it back. Without such a doctor the report goes out at once, and says that nobody checked it.
5. The **patient and the family** they allow see it on their phone: every value on its usual range, what it means in their language, earlier values, the pictures, and a page to print.
6. A **dangerous value** reaches the ordering doctor before the signature, and stays on their list until they mark it as read. A signed report can only be corrected with a reason; the old one stays readable and everyone is told.

The usual ranges in `src/core/tests.ts` are starting values for adults. The hospital's own lab must confirm them under **Test ranges** before real use. Pictures are photos or exported images (JPEG, PNG, WebP). A direct connection to the machines (DICOM, PACS, analysers) is not built.

## Ambulances and emergencies

1. **Emergency help** is on the first page, even before signing in. **Call 108** comes first: an ordinary phone call to the government's free ambulance. SevaCare has no link to 108, and the app says so.
2. Signed in, a patient or attender presses once, and once more to confirm. The request, with the place, the phone number and what happened, goes to the **nearest hospital with a free ambulance**: this one, or a connected one. First aid for that problem stays on the screen until help comes.
3. The **front desk** sees it at the top of **Ambulance**, with a clock. The best vehicle and a free driver are chosen already.
4. The **driver** has one screen: the way, one big button for the next step, and calls to the family and the hospital. With the patient, the driver sends how they are.
5. **Nurses and doctors** see who is coming, how the patient is and in how many minutes, and say where the team waits. The driver and the family read it.
6. The **fare** goes on the bill of a patient with an open visit. Otherwise the desk collects it, or joins the trip to a patient.

An ambulance can also be **booked for a day and time**, to the hospital or home. Under **Setup, Ambulances**, add the vehicles, prices and the hospital's place on the map, and add drivers under Staff.

Minutes are worked out from the straight distance, not from traffic. The driver's place is read only while a trip is open and the app is on the screen. A doctor must approve the first aid texts (`fa_` in `src/core/words.ts`) before real use.

## Connected hospitals

A patient gets a code at hospital B, types it under **Bring from a hospital** at hospital A, and B's visits, tests, vaccines and allergies are copied into their record at A. The date of birth must match, only the hospitals listed here can be asked, and the patient sees at B who opened the record.

In `.env`, list the others by name and address: `CONNECTED_HOSPITALS=City Care=https://care.city.example, Lake View=https://care.lakeview.example`. Each hospital keeps its own database. In the sample hospital, two invented hospitals can be tried with the code 11111-11111. For emergencies, all of them also need the same `CONNECTED_KEY`, a long secret that you share only with each other. With it they can see how many ambulances and emergency beds are free, and pass a request on. This is SevaCare's own link. It is not the national ABDM network.

## How the apps talk to it

`POST /api/<action>` with a JSON body and `Authorization: Bearer <token>`. Errors are `{code, message}`. `/live` is a WebSocket: send the token, then hear `changed` when something the person can see has changed. Work saved without internet is sent later with `x-once` (a key, so it counts once) and `x-at` (when it was done); anything older than a day is refused.

## How it is arranged

| Folder | What is in it |
| --- | --- |
| `src/core/` | Every hospital rule: who may do what, visits, bills, insurance, discharge. No network or database code |
| `src/core/actions/` | One file for each part of the hospital |
| `src/http/` | Web server, PostgreSQL, SMS, Razorpay, Firebase |
| `tests/` | The rules, run in memory, on the built-in database and on PostgreSQL. `scenarios.test.ts` follows ten real situations from start to finish across all the roles |
| `tools/` | Writes the files the Android app shares with the server |

```sh
npm run check   # types
npm test        # add TEST_DATABASE_URL and TEST_DATABASE_URL_2, two empty databases, to also test on PostgreSQL
```

After changing words, icons, names or rules, update the two apps, cloned next to this repository: `npm run android:shared && npm run android:sample` here, and `npm run shared` in the website.

## Security

What the server does by itself:

- **Signing in:** codes work once, for five minutes, with five tries. Passwords are kept as a slow salted hash, easy ones are refused, and five wrong tries lock the password for 15 minutes. The answer never shows who has an account. Staff are signed out after 12 hours.
- **Signed-in devices:** everyone sees where their account is open and can sign out any device. A sign-in on a new device is announced. Switching off a staff account or changing its number ends every session at once.
- **Who may do what** is decided on the server for each request, never on a screen. Opening a health record, a document or a patient's file is written to **Activity**, together with locked accounts. Entries cannot be changed in the app.
- **Requests** are checked and limited in number and size. Stored photos must really be photos. Browsers get a strict content policy, and other websites cannot use the server or the live line.
- **Payments** count only with Razorpay's signature. Practice payments exist only in the sample hospital.
- Used codes, old sessions and old push addresses are deleted.

What the hospital has to do: HTTPS in front, `TRUST_PROXY` set to the real number of proxies, a disk or database that is encrypted, daily backups kept elsewhere, updates, and an independent security test. To report a problem, see [SECURITY.md](SECURITY.md).

## Before real patients use it

- Try it with real staff on one ward, and have a clinician approve the clinical screens. The allergy stop compares names only; it is not a drug interaction checker.
- Have Hindi, Kannada and Telugu checked by native speakers.
- Have the blood bank officer approve the blood rules. The app refuses wrong groups and expired bags, but the lab's own crossmatch decides.
- Check that the name SevaCare is free to use as a trademark, web address and app name.
- Get an independent security test, and legal advice on the DPDP Act and medical record rules.
- Check bill and insurance results against your own past bills. Policies differ.

## Not included yet

- At a real hospital the insurance desk records what the insurer answers. Sending claims electronically needs registration on the National Health Claims Exchange. Only the sample hospital has insurance companies that answer and pay inside the app.
- A claim keeps what was approved, what reached the bank, the tax taken at source and what is missing. The desk can ask for more, remind, and close a short payment. Nothing missing is charged to the family.
- Salaries are worked out from the monthly salary, unpaid days, additions and cuts, with PF, ESI, professional tax and an estimate of income tax. The figures are those of December 2026 with Karnataka's professional tax, set under Salaries, Salary rules. The hospital's accountant must confirm them. No money is moved and no return is filed.
- The ABHA number is stored but not linked to ABDM. Phone numbers, rupees and tax year follow India.
- Scan pictures are uploaded by hand and lab values are typed: no link to scan or lab machines yet. No video visits or iPhone app.
- No link to the 108 or 112 control rooms, no live map and no traffic. Calling 108 is a phone call.
- One server at a time. Running several needs a shared channel for live updates.
