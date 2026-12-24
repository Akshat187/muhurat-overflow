import {createCipheriv,createDecipheriv,randomBytes,createHmac} from "node:crypto";
// KMS envelope in production: dataKey from KMS GenerateDataKey, encryptedDataKey stored.
// Local/test: injected dataKey + hmacKey. Never log phone.
export function encryptContact(phone,{dataKey,hmacKey,keyId="local",hmacKeyVersion=1}={}){
 if(!dataKey||!hmacKey) throw new Error("CONTACT_VAULT_NOT_CONFIGURED");
 const iv=randomBytes(12), c=createCipheriv("aes-256-gcm",dataKey,iv);
 const ct=Buffer.concat([c.update(String(phone),"utf8"),c.final()]);
 return {ciphertext:ct.toString("base64"),iv:iv.toString("base64"),tag:c.getAuthTag().toString("base64"),keyId,phoneHash:createHmac("sha256",hmacKey).update(String(phone)).digest("hex"),phoneHashKeyVersion:hmacKeyVersion,last4:String(phone).slice(-4)};
}
export function decryptContact(rec,{dataKey}={}){
 const d=createDecipheriv("aes-256-gcm",dataKey,Buffer.from(rec.iv,"base64"));
 d.setAuthTag(Buffer.from(rec.tag,"base64"));
 return Buffer.concat([d.update(Buffer.from(rec.ciphertext,"base64")),d.final()]).toString("utf8");
}
export const REVEAL_PURPOSES=["verification","booking","payment","support"];
export async function encryptContactKms(phone,{kms,keyId,hmacSecret,hmacKeyId}){
 if(!kms||!keyId||(!hmacSecret&&!hmacKeyId)) throw new Error("CONTACT_VAULT_NOT_CONFIGURED");
 let mac=null; if(hmacKeyId){const m=await kms.generateMac({KeyId:hmacKeyId,Message:Buffer.from(phone),MacAlgorithm:"HMAC_SHA_256"}); mac=Buffer.from(m.Mac).toString("hex");}
 const dk=await kms.generateDataKey({KeyId:keyId,KeySpec:"AES_256",EncryptionContext:{purpose:"contact-encryption"}});
 const r=encryptContact(phone,{dataKey:dk.Plaintext,hmacKey:hmacSecret||Buffer.alloc(32),keyId}); if(mac)r.phoneHash=mac; return {...r,encryptedDataKey:Buffer.from(dk.CiphertextBlob).toString("base64")};
}
export async function decryptContactKms(rec,{kms}){
 const dk=await kms.decrypt({CiphertextBlob:Buffer.from(rec.encryptedDataKey,"base64"),EncryptionContext:{purpose:"contact-encryption"}});
 return decryptContact(rec,{dataKey:dk.Plaintext});
}
