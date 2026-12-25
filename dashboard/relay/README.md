# وسيط إرسال الإشعارات — Jeebak Notification Relay

الداشبورد يكتب الإشعارات في مجموعة Firestore `notifications` بحالة `queued`.
هذا الوسيط (Cloudflare Worker مجاني) يعمل كل دقيقة: يقرأ المستحقة
(`status=queued` و`scheduledAt <= الآن`)، يرسلها عبر FCM HTTP v1،
ثم يكتب `status=sent` مع `sentAt` و`fcmMessageId`، أو `status=failed` مع `error`.

الاستهداف:
- `targetType=all|guests|registered` ← موضوع FCM: `all_users` / `guests` / `registered`
  (التطبيق يشترك في المواضيع عند تسجيل رمز FCM).
- `targetType=user` و`target=<userId>` ← يقرأ `users/{userId}.fcmToken` ويرسل لجهازه.

## النشر (يحتاج حساب Cloudflare المجاني للمالك — خطوة واحدة)

1. من Firebase Console ← Project settings ← Service accounts ←
   **Generate new private key**، واحفظ ملف JSON سرًا (لا يُرفع لأي مستودع).
2. ثبّت أداة النشر وسجّل الدخول:
   ```
   npm i -g wrangler
   wrangler login
   ```
3. من مجلد `relay/`:
   ```
   wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON   # الصق محتوى ملف JSON كاملًا
   wrangler secret put RELAY_SECRET                    # أي نص عشوائي طويل
   wrangler deploy
   ```
4. اختبار فوري دون انتظار الدقيقة:
   ```
   curl -X POST https://jeebak-notification-relay.<حسابك>.workers.dev/run \
     -H "Authorization: Bearer <RELAY_SECRET>"
   ```
   الرد يعرض عدد المعالجة ونتائجها. بعدها يعمل تلقائيًا كل دقيقة.

## ملاحظات
- الخطة المجانية تكفي: 1440 تشغيلًا يوميًا من حد 100 ألف طلب/يوم.
- لا أسرار في الكود؛ مفتاح حساب الخدمة في أسرار Worker فقط.
- إن فشل إشعار (رمز جهاز منتهٍ مثلًا) تظهر حالته «فشل» في سجل الداشبورد
  مع سبب الخطأ في حقل `error`.
- بديل Firebase Cloud Functions يتطلب خطة Blaze (بطاقة ائتمان) حتى لو
  ضمن الحدود المجانية، لذلك اخترنا Cloudflare المجاني بالكامل.
