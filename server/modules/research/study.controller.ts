import { Controller, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { StudyService } from './study.service.ts';
import { ShapeService } from './shape.service.ts';

type Signed = Request & { user: { id: string } };

export class StudyController {
  private readonly reverse: StudyService;
  private readonly shape: ShapeService;
  constructor(reverse: StudyService, shape: ShapeService) {
    this.reverse = reverse;
    this.shape = shape;
  }
  reverseStudy(req: Signed, res: Response) { return this.reverse.handle(req, res); }
  shapePool(req: Signed, res: Response) { return this.shape.handle(req, res); }
}
Controller('api/research')(StudyController);
Inject(StudyService)(StudyController, undefined, 0);
Inject(ShapeService)(StudyController, undefined, 1);
function route(name: keyof StudyController, method: MethodDecorator) {
  const proto = StudyController.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
  Req()(proto, name, 0);
  Res()(proto, name, 1);
  method(proto, name, descriptor);
}
route('reverseStudy', Post('reverse-study'));
route('shapePool', Post('shape-pool'));
