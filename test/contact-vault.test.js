import test from "node:test"; import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {encryptContact,decryptContact} from "../src/contact-vault.js";
test("contact vault encrypt/decrypt, tamper fails, hmac separate",()=>{
 const k=randomBytes(32),h=randomBytes(32);
 const r=encryptContact("9812345678",{dataKey:k,hmacKey:h});
 assert.equal(decryptContact(r,{dataKey:k}),"9812345678");
 assert.equal(r.last4,"5678"); assert.ok(!JSON.stringify(r).includes("9812345678"));
 assert.throws(()=>decryptContact({...r,ciphertext:Buffer.from("x").toString("base64")},{dataKey:k}));
 assert.throws(()=>encryptContact("9812345678",{}),/NOT_CONFIGURED/);
});
import {encryptContactKms,decryptContactKms} from "../src/contact-vault.js";
test("KMS mock envelope, failure safe",async()=>{
 const k=randomBytes(32);
 const kms={generateDataKey:async()=>({Plaintext:k,CiphertextBlob:k}),decrypt:async()=>({Plaintext:k})};
 const r=await encryptContactKms("9812345678",{kms,keyId:"alias/muhurat-contact-vault",hmacSecret:randomBytes(32)});
 assert.equal(await decryptContactKms(r,{kms}),"9812345678");
 await assert.rejects(()=>encryptContactKms("9812345678",{}),/NOT_CONFIGURED/);
});
