# Supabase setup

1. Create a Supabase project and run [`schema.sql`](./schema.sql) in the SQL Editor. If the schema was already installed, rerun it to add the unique provider checkout reference used for idempotent payment completion.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for the Vite client.
3. Set `SUPABASE_URL` to the same project URL as `VITE_SUPABASE_URL`, plus `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` for the Vercel functions. Keep the secret key server-only; never prefix it with `VITE_`. The schema grants the server role the table permissions needed for deposit writes.
4. Configure the Supabase Auth site URL and redirect URLs for the deployed site. Enable email confirmation if required.
5. A MakamescoPay webhook is optional. The checkout verifies payment by polling the provider status endpoint. If you also register a webhook for `payment.completed`, `payment.failed`, and `payment.cancelled`, point it to `https://<your-domain>/api/mpesa/webhook`. Register it from the provider dashboard or with `POST https://mpesa.makamescopay.com/api/webhooks` using your MakamescoPay API key and this body:

   ```json
   {
     "url": "https://<your-domain>/api/mpesa/webhook",
     "events": ["payment.completed", "payment.failed", "payment.cancelled"]
   }
   ```

   Save the returned webhook signing secret as `MAKAMESCOPAY_WEBHOOK_SECRET` in Vercel and your local `.env`. The callback verifies the provider's raw-body HMAC signature and updates only a deposit already saved by the verified status flow.

6. Add an administrator after registering that account:

   ```sql
   update public.profiles
   set role = 'admin'
   where lower(email) = lower('admin@example.com');
   ```

The app starts an STK Push through `POST /api/mpesa/create`; this does not write payment records to Supabase. It polls `POST /api/mpesa/status?reference=<checkoutRequestId>` and saves the membership application and deposit only after MakamescoPay reports `completed` and the server verifies the paid amount and phone number. `GET /api/mpesa/status?reference=...` is read-only. Keep the checkout page open until it confirms records were saved; if Supabase is temporarily unreachable after payment, retry the status check. The checkout reference is unique in both tables so a status retry does not create duplicate records. `GET /api/mpesa/config` returns only whether the provider is configured; it never exposes the API key. Do not mark deposits paid from browser code.
