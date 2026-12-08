# Supabase setup

1. Create a Supabase project and run [`schema.sql`](./schema.sql) in the SQL Editor.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for the Vite client.
3. Set `SUPABASE_URL` to the same project URL as `VITE_SUPABASE_URL`, plus `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` for the Vercel functions. Keep the secret key server-only; never prefix it with `VITE_`. The schema grants the server role the table permissions needed for deposit writes.
4. Configure the Supabase Auth site URL and redirect URLs for the deployed site. Enable email confirmation if required.
5. Register a MakamescoPay webhook for `payment.completed`, `payment.failed`, and `payment.cancelled`, pointing to `https://<your-domain>/api/mpesa/webhook`. You can register it from the provider dashboard or with `POST https://mpesa.makamescopay.com/api/webhooks` using your MakamescoPay API key and this body:

   ```json
   {
     "url": "https://<your-domain>/api/mpesa/webhook",
     "events": ["payment.completed", "payment.failed", "payment.cancelled"]
   }
   ```

   Save the returned webhook signing secret as `MAKAMESCOPAY_WEBHOOK_SECRET` in Vercel and your local `.env`. The callback verifies the provider's raw-body HMAC signature and only updates a deposit matching its checkout ID and amount.

6. Add an administrator after registering that account:

   ```sql
   update public.profiles
   set role = 'admin'
   where lower(email) = lower('admin@example.com');
   ```

The M-Pesa endpoint records each deposit as `initiated`, then `pending` after MakamescoPay accepts the STK request. The signed webhook changes it to `succeeded` or `failed`. A successful STK response alone is not proof of payment. Do not mark deposits paid from browser code.
