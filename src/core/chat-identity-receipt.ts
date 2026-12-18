type Chat = { source:'codex'|'opencode'; id:string };
type Binding = { roleId:string; bindingId:string; bindingEpoch:number };

export function chatIdentityReceipt(input:{
  binding:Binding|null; hostId:string|null; chat:Chat|null; connectionScoped:boolean;
}) {
  const {binding,hostId,chat,connectionScoped}=input;
  return {
    protocol:'mindpond.chat-identity.v1',
    mode:binding?'role':connectionScoped?'unbound_connection':chat?'unbound_chat':'unidentified',
    roleId:binding?.roleId??null,
    bindingId:binding?.bindingId??null,
    bindingEpoch:binding?.bindingEpoch??null,
    hostId,
    chat
  };
}
