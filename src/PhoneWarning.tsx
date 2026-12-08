import {useEffect,useRef} from 'react'

export function PhoneWarning({onRevise,onAccept}:{onRevise:()=>void;onAccept:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(dialog.current&&!dialog.current.open)dialog.current.showModal()},[])
  return <dialog ref={dialog} className="customer-record-dialog" aria-label="Conferência de telefone"
    onCancel={event=>{event.preventDefault();onRevise()}}>
    <p>Este número está fora do formato habitual. Deseja salvar assim mesmo?</p>
    <div className="identity-choice">
      <button type="button" autoFocus onClick={onRevise}>Revisar número</button>
      <button type="button" onClick={onAccept}>Salvar assim mesmo</button>
    </div>
  </dialog>
}
