import { account, endpoint } from '../lib/http.mjs';
import { readPosition } from '../lib/risk.mjs';

export const GET = endpoint(params => readPosition(account(params.get('address'))));
