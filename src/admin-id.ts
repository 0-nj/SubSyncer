import {createHash} from 'node:crypto';
/** A stable UUID that cannot be used as the private installation token. */
export function adminUserId(token:string):string {
 const hex=createHash('sha256').update('admin-install:'+token).digest('hex').slice(0,32).split('');hex[12]='8';hex[16]='8';
 const id=hex.join('');return [id.slice(0,8),id.slice(8,12),id.slice(12,16),id.slice(16,20),id.slice(20)].join('-');
}
