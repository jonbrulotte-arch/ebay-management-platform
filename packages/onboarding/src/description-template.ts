/**
 * The store's eBay description, converted from the two Salsify formula blocks the listings were
 * built with. It can be edited on Onboarding → Settings; the fields it can use are listed in
 * template.ts.
 */
export const DEFAULT_DESCRIPTION_TEMPLATE = `<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{title}}</title>
<link href="https://fonts.googleapis.com/css?family=Arimo:400,400i,700|Raleway:700" rel="stylesheet">
<link rel="stylesheet" href="https://meotech.org/ebay/jonbrulotte/style.css">
<link href="https://maxcdn.bootstrapcdn.com/font-awesome/4.7.0/css/font-awesome.min.css" rel="stylesheet">
<div clas="wrap">
   <section class="main-wrap">
      <header class="wrap">
         <div class="inner-wrap flex-head">
            <div class="logo">
               {{#if brandLogo}}<img class="headlogo" src="{{brandLogo}}" alt="">{{/if}}
            </div>
            <ul class="nav">
               <li><a href="https://www.ebay.com/str/rakdistribution" target="_blank"><i class="fa fa-home" aria-hidden="true"></i>HOME</a></li>
               <li><a href="https://www.ebay.com/str/rakdistribution#tab1" target="_blank"><i class="fa fa-info" aria-hidden="true"></i>ABOUT</a></li>
               <li><a href="https://www.ebay.com/str/rakdistribution#tab2" target="_blank"><i class="fa fa-star" aria-hidden="true"></i>FEEDBACK</a></li>
               <li><a href="https://contact.ebay.com/ws/eBayISAPI.dll?ShowSellerFAQ&iid={{ebayId}}&requested=rakdistribution&redirect=0&frm=284&rt=nc&ssPageName=PageSellerM2MFAQ_VI&_trksid=p2047675.m3561.l1499" target="_blank"><i class="fa fa-phone" aria-hidden="true"></i>CONTACT</a></li>
            </ul>
         </div>
      </header>
      <main class="wrap">
         <div class="inner-wrap flex-main">
            <div class="prod-img-cont">
               <img class="main-img" src="{{image1}}" alt="!">
            </div>
            <div class="prod-desc-cont">
               <h2>{{title}}</h2>
               <div class="card desc desc-side">
                  <div>
                     <span>Price: </span> <span class="price">{{price}}</span>
                  </div>
                  <a class="btn" href="https://www.ebay.com/str/rakdistribution" target="_blank">Browse Our Shop »</a><a class="btn" href="https://contact.ebay.com/ws/eBayISAPI.dll?ShowSellerFAQ&iid={{ebayId}}&requested=rakdistribution&redirect=0&frm=284&rt=nc&ssPageName=PageSellerM2MFAQ_VI&_trksid=p2047675.m3561.l1499" target="_blank">Ask a Question »</a>
               </div>
               <div class="features">
                  <h2>FEATURES:</h2>
                  <ul>
                     {{#each features limit=3}}<LI>{{#if this.label}}<b>{{this.label}}</b> - {{/if}}{{this.text}}</LI>{{/each}}
                  </ul>
               </div>
            </div>
            <div class="sellers">
               <div class="card">
                  <i class="fa fa-shield" aria-hidden="true"></i>
                  <div>
                     <h3>Free Returns</h3>
                     <p>Ordered the wrong size? Rest assured. Return your product in new condition for a full refund within 60-days for free.</p>
                  </div>
               </div>
               <div class="card">
                  <i class="fa fa-truck" aria-hidden="true"></i>
                  <div>
                     <h3>Next Day Fulfillment</h3>
                     <p>All orders placed after 10am PST will ship out the next business day or sooner (Mon-Fri).</p>
                  </div>
               </div>
               <div class="card">
                  <i class="fa fa-comments" aria-hidden="true"></i>
                  <div>
                     <h3>Customer Support</h3>
                     <p>We know that sometimes there are issues with your order, reach out to us for help anytime!</p>
                  </div>
               </div>
            </div>
         </div>
      </main>
   </section>
   <section class="secondary-wrap">
      <div class="wrap">
         <div class="inner-wrap tabs">
            <input class="tabbers" type="radio" name="tabs" id="tab1" checked=""> 
            <label class="tabbers" for="tab1"> 
            <i class="fa fa-tags" aria-hidden="true"></i>
            <span>Product Description</span> 
            </label> 
            <input class="tabbers" type="radio" name="tabs" id="tab2"> 
            <label class="tabbers" for="tab2"> 
            <i class="fa fa-cubes" aria-hidden="true"></i>
            <span>Delivery &amp; Returns</span> 
            </label>
            <input class="tabbers" type="radio" name="tabs" id="tab3"> 
            <label class="tabbers" for="tab3"> 
            <i class="fa fa-certificate" aria-hidden="true"></i>
            <span>Warranty</span> 
            </label>
            <div id="tab-content1" class="tab-content">
               <h3>{{title}}</h3>
               <div class="half">
                  <div class="item">
                     <p class="dec-text">{{{Product Description}}}{{#if features}}<UL>{{#each features limit=9}}<LI>{{#if this.label}}<b>{{this.label}}</b> - {{/if}}{{this.text}}</LI>{{/each}}</UL>{{/if}}</p>
                  </div>
                  <div class="item img"><div><img width="100%" src="{{#if image2}}{{image2}}{{else}}{{image1}}{{/if}}" alt="Product Image"></div>{{#if sizingChart}}<div><img width="100%" src="{{sizingChart}}" alt="Product Image"></div>{{else}}{{#if image3}}<div><img width="100%" src="{{image3}}" alt="Product Image"></div>{{/if}}{{/if}}</div>
               </div>

               <!-- PROP 65 WARNING START -->
               {{#if prop65}}<div class="abou-sec">
                  <p align="center"><img src="https://salsify.exavault.com/p/Customers/Steelman/CSS/Prop65Warning.jpg" alt="California Prop 65 Warning: Cancer and Reproductive Harm - www.P65Warnings.ca.gov"></p>
               </div>{{/if}}
               <!-- PROP 65 WARNING END -->

               <!-- VIDEO SECTION START -->
               {{#if videos}}<div class="abou-sec">
                  <h3>PRODUCT VIDEO</h3>
                  {{#each videos limit=3}}<p><video width="100%" height="auto" controls>
                     <source src="{{this}}" type="video/mp4">
                  </video></p><br>{{/each}}
               </div>{{/if}}
               <!-- VIDEO SECTION END -->

               <!-- RELATED PRODUCTS SECTION START -->
               {{#if relatedProducts}}<div class="features">
                  <h3>RELATED PRODUCTS</h3>
                  <u><ul>{{#each relatedProducts limit=30}}<LI><a href="{{this.url}}">{{this.title}}</a></LI>{{/each}}</ul></u>
               </div>{{/if}}
               <!-- RELATED PRODUCTS SECTION END -->
               <div class="abou-sec">
                  <h3 >ABOUT RAK</h3>
                  <p>RAK Distribution is a USA-located distributor and online retailer of specialty tools, hand tools, home improvement products, personal protection equipment (PPE), storage products, sporting goods, and apparel. Our mission is to identify, develop, manufacture, and sell the highest quality goods, tools and equipment at affordable prices to the hard-working consumer. Have questions? Our dedicated team is here to help. Contact Us!</p>
               </div>
            </div>
            <p></p>
            <div id="tab-content2" class="tab-content">
               <h3>Delivery</h3>
               <p><b>Can I have my order shipped to me faster?</b> <br> 
Unfortunately, at this time, Expedited Shipping is not available. See below for our estimated delivery time frames.
<br><br>
<b>When will my order ship after I place my order?</b><br>  
Most orders are shipped out within 12-24 hours during the business week and delivered within 1-5 days depending on delivery method and receiving address.
<br><br>
<b>How will my order ship?</b>  <br>
All of our products ship from one of our self-operated US distribution centers via one of the following shipping methods below:
<br><br>
 USPS First Class (* 1-4 day delivery)<br>
 UPS Surepost (* 5-10 day delivery)<br>
 UPS Ground (* 3-7 day delivery) 
<br><br>
*The delivery times referenced are strictly estimates and are not guaranteed delivery times promised by the seller. 
<br><br>
<b>Do you provide tracking?</b> <br> 
All orders are shipped using a trackable USPS or UPS shipping method. Your tracking number will be uploaded to eBay upon shipping and you'll receive an email confirmation from eBay once your order ships.
<br><br>
<b>¿Puedo recibir mi pedido más rápido?</b><br>
Desafortunadamente, en este momento, el envío urgente no está disponible. Consulte a continuación nuestros plazos de entrega estimados.
<br><br>
<b>¿Cuándo se enviará mi pedido después de realizar mi pedido?</b><br>
La mayoría de los pedidos se envían en un plazo de 12 a 24 horas durante la semana laboral y se entregan en un plazo de 1 a 5 días, según el método de entrega y la dirección de recepción.
<br><br>
<b>¿Cómo se enviará mi pedido?</b><br>
Todos nuestros productos se envían desde uno de nuestros centros de distribución autónomos en EE. UU. A través de uno de los siguientes métodos de envío a continuación:
<br><br>
 USPS First Class (* entrega de 1 a 4 días)<br>
 UPS Surepost (* entrega de 5 a 10 días)<br>
 UPS Ground (* entrega de 3-7 días)
<br><br>
* Los plazos de entrega a los que se hace referencia son estrictamente estimativos y no están garantizados los plazos de entrega prometidos por el vendedor.
<br><br>
<b>¿Proporciona seguimiento?</b><br>
Todos los pedidos se envían mediante un método de envío rastreable de USPS o UPS. Su número de seguimiento se cargará en eBay al momento del envío y recibirá una confirmación por correo electrónico de eBay una vez que se envíe su pedido.
               </p>
               &nbsp;&nbsp;
               <h3>Returns</h3>
               <p> <b>Can I return all or part of my order?</b>  <br>
Yes, we offer free 60-day returns for all unused products returned in new condition. To initiate a return please go here: <a href="https://www.ebay.com/help/buying/returns-refunds/return-item-refund?id=4041">https://www.ebay.com/help/buying/returns-refunds/return-item-refund?id=4041</a>.
<br><br>
<b>I ordered the wrong size, can I exchange it for the correct size?</b>  <br>
Yes, we want to make sure your item(s) fit perfectly so we provide free returns for new items with packaging intact. We are not able to accept returns for used item(s) or item(s) not in packaging. Please contact us for additional questions.
<br><br>
<b>¿Puedo devolver todo o parte de mi pedido?</b>   <br>
Sí, ofrecemos devoluciones gratuitas de 60 días para todos los productos no utilizados devueltos en nuevas condiciones. Para iniciar una devolución, vaya aquí: <a href="https://www.ebay.com/help/buying/returns-refunds/return-item-refund?id=4041">https://www.ebay.com/help/buying/returns-refunds/return-item-refund?id=4041</a>.
<br><br>
<b>Pedí el tamaño incorrecto, ¿puedo cambiarlo por el tamaño correcto?</b> <br>  
Sí, queremos asegurarnos de que sus artículos se ajusten perfectamente, por lo que ofrecemos devoluciones gratuitas para artículos nuevos con el embalaje intacto. No podemos aceptar devoluciones de artículos usados o artículos que no estén empaquetados. Comuníquese con nosotros si tiene preguntas adicionales.</p>
            </div>
            <div id="tab-content3" class="tab-content">
               <h3>Warranty</h3>
               <p><b>Is my purchase covered under a product warranty?</b><br>
For products that are sold under warranty, we offer a limited warranty on all products and warrant to the original purchaser that covered products are free of defects in material and workmanship at the time of purchase and for the period noted in the product description. If you are unsure about the warranty coverage of a product, please reach out to our customer service and they will be happy to help.
<br><br>
<b>¿Mi compra está cubierta por la garantía del producto?</b><br>
Para los productos que se venden bajo garantía, ofrecemos una garantía limitada en todos los productos y garantizamos al comprador original que los productos cubiertos están libres de defectos de materiales y mano de obra en el momento de la compra y durante el período indicado en la descripción del producto. Si no está seguro de la cobertura de la garantía de un producto, comuníquese con nuestro servicio de atención al cliente y ellos estarán encantados de ayudarle.
<br><br>
<b>Do you warranty products directly?</b><br>
YES! We stand by the quality of the products we sell and we are an established warranty service center for all products that we sell. Regardless of the product's brand, if you experience a defect covered under the warranty of the item, contact our customer service team and they will make sure your issue is painlessly taken care of!
<br><br>
<b>¿Garantizan los productos directamente?</b><br>
¡SÍ! Respaldamos la calidad de los productos que vendemos y somos un centro de servicio de garantía establecido para todos los productos que vendemos. Independientemente de la marca del producto, si experimenta un defecto cubierto por la garantía del artículo, comuníquese con nuestro equipo de servicio al cliente y ellos se asegurarán de que su problema se resuelva sin problemas.</p>
            </div>
         </div>
      </div>
   </section>
   <footer>
      <div class="wrap">
         <div class="inner-wrap footer">
            <ul class="footer-nav">
               <li><a href="https://www.ebay.com/str/rakdistribution" target="_blank"><i class="fa fa-home" aria-hidden="true"></i>HOME</a></li>
               <li><a href="https://www.ebay.com/str/rakdistribution#tab1" target="_blank"><i class="fa fa-info" aria-hidden="true"></i>ABOUT</a></li>
               <li><a href="https://www.ebay.com/str/rakdistribution#tab2" target="_blank"><i class="fa fa-star" aria-hidden="true"></i>FEEDBACK</a></li>
               <li><a href="https://contact.ebay.com/ws/eBayISAPI.dll?ShowSellerFAQ&iid={{ebayId}}&requested=rakdistribution&redirect=0&frm=284&rt=nc&ssPageName=PageSellerM2MFAQ_VI&_trksid=p2047675.m3561.l1499" target="_blank"><i class="fa fa-phone" aria-hidden="true"></i>CONTACT</a></li>
            </ul>
			
            <div id="innerfooter" style="margin: auto;"><img class="footerlogo"  src="https://salsify.exavault.com/p/Customers/Steelman/ebay_templates/rak/flogo.png"></div>
         </div>
      </div>
   </footer>
</div>
`;
