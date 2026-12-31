import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractWithRules } from '../server/extract-rules.ts';
import { resolveDeadline } from '../server/time.ts';

/** What people really type, in English and in Hindi with English letters: the message, what it is, and its deadline. */
const PHRASES: [string, string | null, string | null][] = [
['Bhai GST certificate bhej do aaj','request','2027-01-06'],['PAN card kal tak bhej dena','request','2027-01-07'],['Kal tak API key activate kar dunga','commitment','2027-01-07'],
['Payment ho gaya hai','completion',null],['DLT approval abhi pending hai','approval_needed',null],['OTP nahi aa raha hai','blocker',null],['Login kaam nahi kar raha','blocker',null],
['Refund screen kab tak hoga?','question',null],['Kya staging ready hai?','question',null],['Main check karke batata hu','commitment',null],['Sender ID register ho gaya','completion',null],
['Invoice abhi tak nahi mila','blocker',null],['Template approve karwa do please','approval_needed',null],['Docs bhej diye hai','completion',null],['Hum Friday tak deploy kar denge','commitment','2027-01-08'],
['Jaldi se server restart kar do','request',null],['Pls share invoice by 10 Jan','request','2027-01-10'],['Any update on the DLT registration?','question',null],['Will do it by EOD','commitment','2027-01-06'],
['PR is ready for review','request',null],['Please review PR 42','request',null],['Pushed the fix to staging','completion',null],['API is throwing 500 on payout','blocker',null],['Still waiting on Leo for the API key','blocker',null],
['Can we get this done before Monday?','request','2027-01-11'],['Need GST certificate','request',null],['Remind me to call the bank tomorrow','request','2027-01-07'],['Kindly do the needful and revert with KYC documents','request',null],
['Meeting at 5pm tomorrow with Textline',null,null],['Good morning',null,null],['Haha ok',null,null],['Thanks a lot!',null,null],['Kal milte hai',null,null],['Theek hai',null,null],['Where are we on the refund flow?','question',null],
['We are going with Razorpay','decision',null],['Deployment done','completion',null],['Invoice sent','completion',null],['Invoice not sent yet','blocker',null],['The build failed again','blocker',null],["I'm on leave tomorrow",null,null],
['Bank ne payment approve kar diya','approval_granted',null],['Not blocked anymore',null,null],['Please bhejo by Friday the logs','request','2027-01-08'],['Parso tak UI complete ho jayega','commitment','2027-01-08'],['Report ready hai','completion',null],
['Kal server down tha',null,null],['I need to go now',null,null],['Kal ki meeting achi thi',null,null],['Check this out!',null,null],['Kya aap logs bhej sakte ho?','question',null],['Payment abhi nahi hua','blocker',null],['Shukrawar tak report bhej dena','request','2027-01-08'],['Send me the invoice','request',null],['Well done',null,null],['Have you sent the invoice?','question',null],['Maine kal docs bhej diye','completion',null],['Testing mein issue aa raha hai','blocker',null],['Token expire ho gaya','blocker',null],['Please don\'t send it yet','request',null],
['Leo bhai DLT form fill karke bhej dijiye','request',null],['Hamne template submit kar diya hai','completion',null],['Server down ho gaya','blocker',null],['Mai aaj sham tak update de dunga','commitment','2027-01-06'],['Can you check why payouts are failing?','request',null],['Got it',null,null],['Waiting for bank confirmation','blocker',null],['We will send the contract by 12 January','commitment','2027-01-12'],['Kaun dekh raha hai ye issue?','question',null],['Client ne demo ke liye bola hai Monday ko',null,null],['Merged',null,null],['Approval mil gaya','approval_granted',null],['Could someone look into the login crash asap?','request',null],['Ye kaam Lena karegi',null,null],
];
for (const [body, type, date] of PHRASES) test(`reads "${body}"`, () => {
  const item = extractWithRules({ id: 1, body, sender: 'Leo', is_me: 0, partial: 0 })[0];
  assert.equal(item?.type ?? null, type); if (type) assert.equal(resolveDeadline(item.deadlinePhrase, '2027-01-06T11:00:00'), date);
});
