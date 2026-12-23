-- A webhook event is processed by one delivery at a time. `claimed_at` is a short lease: while it is
-- fresh, concurrent duplicate deliveries are acknowledged without running the order logic again.
-- If the processing instance dies, the lease expires and the provider's retry finishes the job.
ALTER TABLE payment.payment_webhook_events ADD COLUMN claimed_at timestamptz;
