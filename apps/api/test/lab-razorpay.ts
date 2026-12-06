/**
 * Runs the Razorpay test stub as a process for the LAB browser test (e2e/billing.cjs). Never for production.
 *   RAZORPAY_STUB_KEY_ID=rzp_test_… RAZORPAY_STUB_KEY_SECRET=… npx tsx test/lab-razorpay.ts   (listens on 127.0.0.1:4999)
 */
import { RazorpayStub } from "./razorpay-stub.js";

const id = process.env.RAZORPAY_STUB_KEY_ID;
const secret = process.env.RAZORPAY_STUB_KEY_SECRET;
if (!id || !secret) { console.error("Set RAZORPAY_STUB_KEY_ID and RAZORPAY_STUB_KEY_SECRET"); process.exit(2); }
const stub = await new RazorpayStub(id, secret).start(Number(process.env.RAZORPAY_STUB_PORT ?? 4999));
console.log(`Razorpay TEST stub on ${stub.url}`);
