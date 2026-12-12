declare module "irc-framework" {
  import { EventEmitter } from "node:events";
  export interface MessageEvent {
    nick: string;
    ident: string;
    hostname: string;
    target: string;
    message: string;
    type: "privmsg" | "action" | "notice";
  }
  export class Client extends EventEmitter {
    constructor(options?: Record<string, unknown>);
    user: { nick: string };
    connected: boolean;
    connect(options: Record<string, unknown>): void;
    join(channel: string, key?: string): void;
    part(channel: string, message?: string): void;
    say(target: string, message: string): void;
    action(target: string, message: string): void;
    notice(target: string, message: string): void;
    setTopic(channel: string, topic: string): void;
    changeNick(nick: string): void;
    quit(message?: string): void;
    raw(...args: string[]): void;
  }
  const IRC: { Client: typeof Client };
  export default IRC;
}
