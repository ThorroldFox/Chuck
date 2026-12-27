using Chuck.API;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddChuckCore(builder.Configuration, builder.WebHost);

var app = builder.Build();

app.UseChuckCore();

app.MapChuckCoreEndpoints();

app.Run();
