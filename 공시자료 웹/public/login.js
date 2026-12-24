const form=document.querySelector('#login-form'),button=document.querySelector('#submit'),message=document.querySelector('#error');
form.addEventListener('submit',async event=>{
  event.preventDefault();if(button.disabled)return;button.disabled=true;message.textContent='';
  try{const response=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.querySelector('#password').value})}),value=await response.json();if(!response.ok)throw Error(value.error);window.location.assign('/');}
  catch(error){message.textContent=error.message;button.disabled=false;}
});
