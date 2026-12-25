# جيب الطالب — لوحة التحكم الاحترافية v2

لوحة ويب ثابتة مجانية (صفحة واحدة، عربي RTL، زمردي/ذهبي، وضع فاتح/داكن) منشورة على GitHub Pages:
https://ashrf200005-cloud.github.io/jeebak-privacy/dashboard/
لا أسرار في الكود؛ الحماية الحقيقية في قواعد Firestore وفي الصلاحيات.

## الأقسام
- **نظرة عامة:** KPI (مستخدمون، نشطون، رسائل آشي، حالة التطبيق، MRR، مشتركون وتحويل)، رسم 7 أيام، أكثر الأدوات، الأخطاء/الانهيارات.
- **المستخدمون:** جدول من `users` (مسجلون وضيوف بأسماء/معرّفات مولّدة)، بحث وتصفية، تصدير CSV، إجراءات: منح/تعديل نقاط، حد آشي خاص، ملاحظة، إيقاف/رفع إيقاف.
- **الإحصائيات:** ضيوف/مسجلون، نقاط متداولة، تكلفة آشي التقديرية مقابل السقف، توزيع الإصدارات، احتفاظ وأفواج Cohort.
- **التحكم:** `app_config/main` — حدود آشي (مسجل/ضيف)، نقاط ترحيبية، أدنى إصدار + تحديث إجباري، سقف تكلفة آشي اليومية وتكلفة الرسالة، مزايا (آشي/مزامنة/نقاط/تعريف)، صيانة + رسالة، إعلان (عنوان/نص/بداية/نهاية/تفعيل) مع معاينة هاتف، منح نقاط سريع.
- **الصلاحيات:** `admins/{email}` بأدوار owner/admin/editor/viewer/investor. المالك ashrf200005@gmail.com دائمًا owner. المستثمر والمشاهد عرض فقط. وضع «مشاركة المستثمر» يخفي البريد وكل أدوات التعديل.
- **سجل النشاط:** `admin_log` يُكتب عند حفظ الإعدادات ومنح النقاط وتغيير الصلاحيات وإيقاف المستخدمين.

## مخطط Firestore المتوقع من التطبيق
- `users/{uidOrGuestId}`: displayName/name, email (اختياري للضيف), isGuest, points, ashiDailyLimit (override اختياري), ashiUsedToday, lastActive, appVersion, platform, suspended, notes.
  الضيف: معرّف ثابت مولّد محليًا (مثل guest-xxxx) واسم مولّد، ويُنشأ مستنده عند أول تشغيل/مزامنة.
- `stats/{YYYY-MM-DD}`: date, users, activeUsers, ashiMessagesToday, ashiCostUsd, mrr, subscribers, conversionRate, topTools{tool:count}, retention{d1,d7,d30}, cohorts[{label,users,w1,w2,w4}].
- `crashes/{id}`: title/message, appVersion, device, createdAt.
- `app_config/main`: كما في قسم التحكم أعلاه.
- `points_grants/{id}`: user, points, reason, grantedBy, createdAt, applied.
- `admins/{email}`: email, role, addedBy, createdAt.
- `admin_log/{id}`: action, details, by, role, createdAt.

## قواعد Firestore (تُدمج مع قواعد مزامنة المستخدمين الحالية، لا تُستبدل دون مراجعة)
```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function signedIn() { return request.auth != null; }
    function email() { return request.auth.token.email; }
    function isOwner() { return signedIn() && email() == 'ashrf200005@gmail.com'; }
    function role() {
      return isOwner() ? 'owner'
        : (signedIn() && exists(/databases/$(database)/documents/admins/$(email()))
            ? get(/databases/$(database)/documents/admins/$(email())).data.role : '');
    }
    function canReadDash() { return role() in ['owner','admin','editor','viewer','investor']; }
    function canConfig() { return role() in ['owner','admin','editor']; }
    function canUsers() { return role() in ['owner','admin']; }

    // إعدادات التطبيق: قراءة عامة (التطبيق يقرأها قبل الدخول)، كتابة مالك/مدير/محرر
    match /app_config/{doc} {
      allow read: if true;
      allow write: if canConfig();
    }
    // الصلاحيات: قراءة لأصحاب اللوحة، إدارة للمالك فقط
    match /admins/{doc} {
      allow read: if canReadDash() || (signedIn() && email() == doc);
      allow write: if isOwner();
    }
    // المستخدمون: قراءة لأصحاب اللوحة، تعديل مالك/مدير؛ التطبيق يكتب مستنده (دمج مع قواعد المزامنة الحالية)
    match /users/{doc} {
      allow read: if canReadDash();
      allow update: if canUsers();
      // allow create, update: if <قاعدة مالك المستند/الضيف الحالية في التطبيق>;
    }
    match /points_grants/{doc} {
      allow read: if canReadDash();
      allow create: if canUsers();
      allow update, delete: if isOwner();
    }
    match /stats/{doc} {
      allow read: if canReadDash();
      allow write: if false; // يكتبها التطبيق/وظيفة مجدولة بصلاحيات خادم
    }
    match /crashes/{doc} {
      allow read: if canReadDash();
      allow create: if signedIn();
      allow update, delete: if isOwner();
    }
    match /admin_log/{doc} {
      allow read: if canReadDash();
      allow create: if canConfig() || canUsers();
      allow update, delete: if false;
    }
  }
}
```

## ملاحظات
- جانب التطبيق ما زال يحتاج: إنشاء مستند `users` لكل مستخدم/ضيف وتحديث النشاط والاستهلاك، قراءة `app_config/main` وتطبيقها (حدود، مزايا، إعلان، صيانة، إيقاف)، كتابة `stats` اليومية و`crashes`.
- نطاق الاستضافة مضاف في Firebase Auth Authorized domains (ashrf200005-cloud.github.io).

## وسيط إرسال الإشعارات (FCM Relay)
الداشبورد يجدول الإشعارات في `notifications` بحالة `queued`، والوسيط المجاني
(Cloudflare Worker، كود في `relay/worker.js` بجانب هذا الملف في المستودع المحلي)
يعمل كل دقيقة فيرسل المستحقة عبر FCM ويكتب `sent`/`failed`.
النشر يحتاج حساب Cloudflare المجاني للمالك ومفتاح حساب خدمة Firebase كسرّ
في Worker — الخطوات كاملة في `relay/README.md`. بديل Cloud Functions يتطلب
خطة Blaze، لذلك لم يُختر.
